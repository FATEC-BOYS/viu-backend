import prisma from '../database/client.js'
import { mpPayment } from './mercadoPagoService.js'
import { formatCurrency, formatDate } from '../utils/formatters.js'
import { PAGAMENTO_TRANSITIONS, FATURA_TRANSITIONS, estadosQueLevamA } from '../utils/stateMachine.js'
import { notificacaoService } from './notificacaoService.js'
import { aplicarEstornoNosLivros } from './estornoService.js'
import { processarWebhookComDedup, WebhookIgnoradoError } from './webhookLogService.js'

const MP_PAYMENT_STATUS_MAP: Record<string, string> = {
  pending: 'PENDENTE',
  in_process: 'PROCESSANDO',
  approved: 'APROVADO',
  rejected: 'REJEITADO',
  cancelled: 'CANCELADO',
  refunded: 'ESTORNADO',
  charged_back: 'ESTORNADO',
}

export class PagamentoService {
  async handleWebhookPagamento(mpPaymentId: string) {
    const payment = await mpPayment.get({ id: Number(mpPaymentId) })
    if (!payment?.id) return

    const status = MP_PAYMENT_STATUS_MAP[payment.status ?? ''] ?? 'PENDENTE'
    const metodoPagamento = this.mapPaymentMethod((payment as any).payment_method_id)

    const pagamento = await prisma.pagamento.findUnique({
      where: { mpPaymentId: String(payment.id) },
    })
    if (!pagamento) return

    /*
     * Valor e moeda conferidos contra o que foi cobrado. O webhook diz "o
     * pagamento X foi aprovado"; sem conferir, um pagamento aprovado de
     * outro valor (cobrança adulterada, id trocado) quitava a fatura
     * inteira. Divergência não é erro retentável — retentar não muda o
     * valor — então vira IGNORADO no WebhookLog para reconciliação manual.
     */
    if (status === 'APROVADO') {
      const moeda = (payment as any).currency_id
      if (moeda && moeda !== 'BRL') {
        throw new WebhookIgnoradoError(
          `Pagamento ${payment.id} aprovado em ${moeda}, esperado BRL`,
        )
      }
      const valorGateway = Math.round(Number((payment as any).transaction_amount ?? NaN) * 100)
      if (!Number.isFinite(valorGateway) || valorGateway !== pagamento.valor) {
        throw new WebhookIgnoradoError(
          `Pagamento ${payment.id} aprovado com valor ${valorGateway} centavos, ` +
            `esperado ${pagamento.valor} (pagamento ${pagamento.id})`,
        )
      }
      const referenciaExterna = (payment as any).external_reference
      if (
        referenciaExterna &&
        pagamento.faturaId &&
        String(referenciaExterna) !== pagamento.faturaId
      ) {
        throw new WebhookIgnoradoError(
          `Pagamento ${payment.id} com external_reference ${referenciaExterna} ` +
            `não corresponde à fatura ${pagamento.faturaId}`,
        )
      }
    }

    // Webhook may deliver duplicate or out-of-order events; skip invalid transitions silently
    const allowedNext = PAGAMENTO_TRANSITIONS[pagamento.status] ?? []
    if (status !== pagamento.status && !allowedNext.includes(status)) {
      console.warn(`[pagamento] transição ignorada: ${pagamento.status} → ${status} (id=${pagamento.id})`)
      return
    }

    /*
     * Compare-and-set no status lido: dois webhooks simultâneos do mesmo
     * pagamento não escrevem os dois. Quem perde (count 0) segue para a
     * parte da fatura mesmo assim — ela também é CAS e é quem decide o
     * lançamento no ledger.
     */
    if (status !== pagamento.status) {
      await prisma.pagamento.updateMany({
        where: { id: pagamento.id, status: pagamento.status },
        data: { status, mpStatus: payment.status ?? null, metodoPagamento },
      })
    } else {
      await prisma.pagamento.update({
        where: { id: pagamento.id },
        data: { mpStatus: payment.status ?? null, metodoPagamento },
      })
    }

    if (status === 'APROVADO' && pagamento.faturaId) {
      const fatura = await prisma.fatura.findUnique({
        where: { id: pagamento.faturaId },
        select: { status: true, valorLiquidoDesigner: true, designerId: true },
      })
      const origens = estadosQueLevamA(FATURA_TRANSITIONS, 'PAGA')
      if (fatura && origens.includes(fatura.status)) {
        /*
         * CAS na fatura + ledger por upsert na referência única: exatamente
         * um processamento marca PAGA e lança o crédito, mesmo com webhook
         * duplicado, concorrente ou reprocessado depois de ERRO.
         */
        const marcou = await prisma.$transaction(async (tx) => {
          const { count } = await tx.fatura.updateMany({
            where: { id: pagamento.faturaId!, status: { in: origens } },
            data: { status: 'PAGA', dataPagamento: new Date() },
          })
          if (count === 0) return false
          await tx.ledgerEntry.upsert({
            where: { referencia: `fatura:${pagamento.faturaId}` },
            update: {},
            create: {
              tipo: 'CREDITO',
              valor: fatura.valorLiquidoDesigner,
              descricao: 'Pagamento de fatura recebido',
              referencia: `fatura:${pagamento.faturaId}`,
              designerId: fatura.designerId,
            },
          })
          return true
        })
        if (marcou) {
          notificacaoService.dispatch(
            fatura.designerId,
            'PAGAMENTO_CONFIRMADO',
            'Pagamento confirmado 💰',
            `Um pagamento de ${formatCurrency(fatura.valorLiquidoDesigner)} foi confirmado e adicionado ao seu saldo.`,
            { entidadeTipo: 'FATURA', entidadeId: pagamento.faturaId },
          )
        }
      }
    }

    if (status === 'ESTORNADO' && pagamento.faturaId) {
      /*
       * A escrita mora em `aplicarEstornoNosLivros`, não aqui.
       *
       * A arbitragem também estorna agora, e duas cópias da mesma rotina
       * divergiriam na primeira mudança — com o efeito de debitar o designer
       * duas vezes, ou nenhuma. A função é idempotente por compare-and-set:
       * este webhook chegando depois de a arbitragem já ter estornado não
       * escreve nada.
       */
      await aplicarEstornoNosLivros(pagamento.faturaId, 'Estorno de fatura')
    }
  }

  /*
   * Processa ANTES de o controller responder 200: se falhar, o erro propaga,
   * o MP recebe 500 e retenta, e o WebhookLog em ERRO permite reivindicar o
   * mesmo externalId de novo. Responder 200 antes (como era) + dedup por
   * unique = evento perdido na primeira falha transitória.
   */
  async processarWebhookAsync(externalId: string, tipo: string, mpPaymentId: string, payload: unknown) {
    return processarWebhookComDedup(externalId, tipo, payload, () =>
      this.handleWebhookPagamento(mpPaymentId),
    )
  }

  async listarPagamentos(usuarioId: string) {
    const pagamentos = await prisma.pagamento.findMany({
      where: { usuarioId },
      include: {
        fatura: { select: { id: true, valor: true, descricao: true } },
        assinatura: { select: { id: true, plano: { select: { nome: true, tipo: true } } } },
      },
      orderBy: { criadoEm: 'desc' },
    })

    return pagamentos.map((p) => ({
      ...p,
      valorFormatado: formatCurrency(p.valor),
      criadoEmFormatado: formatDate(p.criadoEm),
    }))
  }

  private mapPaymentMethod(mpMethod?: string): string {
    if (!mpMethod) return 'DESCONHECIDO'
    if (mpMethod === 'pix') return 'PIX'
    if (['bolbradesco', 'pec', 'boleto'].includes(mpMethod)) return 'BOLETO'
    return 'CARTAO_CREDITO'
  }
}

const _svc = new PagamentoService()
export const handleWebhookPagamento = (...args: Parameters<PagamentoService['handleWebhookPagamento']>) => _svc.handleWebhookPagamento(...args)
export const processarWebhookAsync = (...args: Parameters<PagamentoService['processarWebhookAsync']>) => _svc.processarWebhookAsync(...args)
export const listarPagamentos = (...args: Parameters<PagamentoService['listarPagamentos']>) => _svc.listarPagamentos(...args)
