import prisma from '../database/client.js'
import { mpPreApproval } from './mercadoPagoService.js'
import { ASSINATURA_TRANSITIONS } from '../utils/stateMachine.js'
import { notificacaoService } from './notificacaoService.js'
import { env } from '../config/env.js'
import { planoGratuitoDoDesigner } from './planoGratuito.js'
import { assinaturaVigente } from './assinaturaVigente.js'
import { RecusaDeRegra } from '../utils/recusaDeRegra.js'
import { processarWebhookComDedup, WebhookIgnoradoError } from './webhookLogService.js'

const MP_STATUS_MAP: Record<string, string> = {
  authorized: 'ATIVA',
  pending: 'PENDENTE',
  paused: 'PAUSADA',
  cancelled: 'CANCELADA',
}

export class AssinaturaService {
  /**
   * O que vale para esta pessoa — a assinatura, se houver, e o plano em vigor.
   *
   * Antes devolvia só a linha, e `null` quando não havia nenhuma. A tela lia
   * esse `null` como "não tem plano" e mostrava "Você ainda não tem uma
   * assinatura ativa" com um convite para escolher um plano — inclusive para
   * quem acabara de cancelar e para todo designer cadastrado antes de o
   * produto passar a criar a linha do Gratuito. O resto do sistema já os
   * tratava como assinantes do Gratuito; só esta rota discordava.
   */
  async getMinhaAssinatura(usuarioId: string) {
    return assinaturaVigente(usuarioId)
  }

  /**
   * Põe o designer no plano gratuito, no cadastro.
   *
   * O produto já tratava a ausência de assinatura como "está no gratuito" na
   * hora de calcular a taxa da fatura. Só que a tela não sabia disso: o Perfil
   * mostrava "Nenhuma assinatura ativa" para todo designer do VIU, com um
   * botão para escolher um plano que ele já tinha. E o teto de projetos e
   * artes vinha de outro lugar (as variáveis BETA_MAX), então mudar os limites
   * do Gratuito na tela de administração não mudava limite nenhum.
   *
   * Com a linha criada, as três coisas passam a ler o mesmo lugar.
   *
   * Devolve `null` em vez de estourar quando não há plano gratuito cadastrado
   * ou quando o designer já assina algo: nenhum dos dois é motivo para recusar
   * um cadastro, e a taxa continua tendo a saída do `faturaService`.
   */
  async assinarPlanoGratuito(usuarioId: string) {
    const plano = await planoGratuitoDoDesigner()
    if (!plano) return null

    const jaTem = await prisma.assinatura.findFirst({
      where: { usuarioId, status: { in: ['ATIVA', 'PENDENTE'] } },
    })
    if (jaTem) return null

    return prisma.assinatura.create({
      data: { usuarioId, planoId: plano.id, status: 'ATIVA', periodoInicio: new Date() },
      include: { plano: true },
    })
  }

  /*
   * Assinar um plano pago estando no Gratuito é upgrade, não conflito.
   *
   * O cadastro cria a linha do Gratuito como ATIVA (ver
   * `assinarPlanoGratuito`), e esta função recusava qualquer assinatura nova
   * de quem já tinha uma ATIVA ou PENDENTE — sem olhar o plano. Resultado:
   * todo designer cadastrado depois da linha do Gratuito estava
   * impossibilitado de assinar um plano pago, e a tela escondia o motivo
   * atrás de um toast genérico. O Gratuito é o piso da conta, não uma
   * contratação que precise ser cancelada à mão antes do upgrade.
   *
   * O que continua recusado, com a frase dizendo o porquê:
   *   - checkout PENDENTE aberto (concluir ou cancelar aquele primeiro);
   *   - plano pago ATIVA ou PAUSADA (troca de plano pago não existe ainda;
   *     cancelar a atual é o caminho, e o período já pago é preservado).
   */
  async criarAssinatura(usuarioId: string, planoId: string, email: string) {
    const plano = await prisma.plano.findUnique({ where: { id: planoId, ativo: true } })
    if (!plano) throw new Error('Plano não encontrado ou inativo')

    const existentes = await prisma.assinatura.findMany({
      where: { usuarioId, status: { in: ['ATIVA', 'PENDENTE', 'PAUSADA'] } },
      include: { plano: true },
      orderBy: { criadoEm: 'desc' },
    })

    const pendente = existentes.find((a) => a.status === 'PENDENTE')
    if (pendente) {
      throw new RecusaDeRegra(
        `Você já tem um checkout pendente do plano ${pendente.plano.nome}. ` +
          'Conclua ou cancele esse checkout antes de assinar outro plano.',
      )
    }

    const paga = existentes.find((a) => a.plano.precoMensal > 0)
    if (paga) {
      throw new RecusaDeRegra(
        `Você já tem uma assinatura ${paga.status === 'PAUSADA' ? 'pausada' : 'ativa'} ` +
          `do plano ${paga.plano.nome}. Cancele a atual antes de assinar outro plano.`,
      )
    }

    // Só sobra Gratuito (ATIVA/PAUSADA de preço zero), ou linha nenhuma —
    // quem cancelou e venceu, ou quem é anterior à linha do cadastro.
    const gratuitas = existentes.filter((a) => a.plano.precoMensal === 0)

    if (plano.precoMensal === 0) {
      const atual = gratuitas.find((a) => a.planoId === planoId)
      // Já está neste plano: devolver o que existe em vez de recusar um
      // clique que não muda nada — e sem criar uma segunda linha.
      if (atual) return atual
      if (gratuitas.length > 0) {
        throw new RecusaDeRegra('Você já está no plano Gratuito.')
      }
      return prisma.assinatura.create({
        data: { usuarioId, planoId, status: 'ATIVA', periodoInicio: new Date() },
        include: { plano: true },
      })
    }

    // A flag também deve impedir novos checkouts de assinatura paga. O plano
    // gratuito, os cancelamentos e os webhooks existentes continuam disponíveis.
    if (!env.COBRANCA_ATIVA) {
      throw new RecusaDeRegra('A contratação de planos pagos está desabilitada no momento.')
    }

    /*
     * A ordem importa: o gateway primeiro, o banco depois.
     *
     * Se o Mercado Pago recusar ou cair, nada foi escrito e o Gratuito
     * continua exatamente como estava. Cancelar o Gratuito antes de saber
     * se o checkout existe trocaria uma falha transitória do gateway pela
     * perda do plano que a pessoa já tinha.
     */
    const preapproval = await mpPreApproval.create({
      body: {
        reason: `VIU ${plano.nome} - ${plano.tipo}`,
        auto_recurring: {
          frequency: 1,
          frequency_type: 'months',
          transaction_amount: plano.precoMensal / 100,
          currency_id: 'BRL',
        },
        payer_email: email,
        back_url: `${env.FRONTEND_URL}/pagamento/assinatura/confirmacao`,
        status: 'pending',
      },
    })

    try {
      const assinatura = await prisma.$transaction(async (tx) => {
        if (gratuitas.length > 0) {
          /*
           * O Gratuito é encerrado na mesma transação que cria a paga:
           * ATIVA/PAUSADA → CANCELADA, transição que a máquina de estados já
           * permite. O `status` no `where` é o CAS — dois cliques de upgrade
           * simultâneos disputam as mesmas linhas, o segundo encontra zero
           * linhas para encerrar e a transação dele inteira volta atrás,
           * em vez de nascerem dois checkouts pendentes.
           */
          const { count } = await tx.assinatura.updateMany({
            where: {
              id: { in: gratuitas.map((g) => g.id) },
              status: { in: ['ATIVA', 'PAUSADA'] },
            },
            data: { status: 'CANCELADA', renovacaoAutomatica: false },
          })
          if (count !== gratuitas.length) {
            throw new RecusaDeRegra(
              'Sua assinatura mudou enquanto o checkout era criado. Atualize a página e tente de novo.',
            )
          }
        }

        return tx.assinatura.create({
          data: {
            usuarioId,
            planoId,
            status: 'PENDENTE',
            mpPreapprovalId: preapproval.id ?? undefined,
            renovacaoAutomatica: true,
          },
          include: { plano: true },
        })
      })

      return {
        ...assinatura,
        checkoutUrl: (preapproval as any).init_point ?? null,
      }
    } catch (erro) {
      /*
       * A transação voltou atrás — o Gratuito está intacto —, mas o
       * preapproval existe no gateway. Cancelar é best-effort: se nem isso
       * der, ele fica `pending` sem linha local, e o webhook dele é tratado
       * como não vinculado (ver `handleWebhookAssinatura`). O erro que a
       * pessoa lê é o da transação, não o da limpeza.
       */
      if (preapproval.id) {
        await mpPreApproval
          .update({ id: preapproval.id, body: { status: 'cancelled' } })
          .catch(() => {})
      }
      throw erro
    }
  }

  async cancelarAssinatura(id: string, usuarioId: string) {
    const assinatura = await prisma.assinatura.findUnique({ where: { id } })
    if (!assinatura) throw new Error('Assinatura não encontrada')
    if (assinatura.usuarioId !== usuarioId) throw new Error('Acesso negado')
    /*
     * PENDENTE também cancela: é o checkout que a pessoa abriu e não
     * concluiu (PENDENTE → CANCELADA já é transição válida). Sem esta saída,
     * quem desistia do upgrade ficava preso — o checkout pendente barrava
     * qualquer assinatura nova e não havia botão que o encerrasse.
     * Cancelar devolve a pessoa ao Gratuito, que é o piso da conta.
     */
    if (!['ATIVA', 'PAUSADA', 'PENDENTE'].includes(assinatura.status)) {
      throw new Error('Esta assinatura não pode ser cancelada agora. Atualize a página e confira o status dela.')
    }

    // A cobrança recorrente para no gateway de qualquer forma: o que se
    // decide aqui embaixo é só até quando o acesso já pago continua valendo.
    if (assinatura.mpPreapprovalId) {
      await mpPreApproval.update({
        id: assinatura.mpPreapprovalId,
        body: { status: 'cancelled' },
      })
    }

    /*
     * Cancelar desliga a renovação; não confisca o que já foi pago.
     *
     * Escrevia `CANCELADA` na hora, e como `taxaDoDesigner` e
     * `requirePlanLimit` só enxergam `ATIVA`, o acesso caía no mesmo segundo.
     * Conferido no app: com 27 dias pagos pela frente, `POST /projetos` passou
     * de aceito para `402 "Você chegou ao limite do beta: 3 projetos"` logo
     * depois do clique — enquanto o diálogo prometia, com todas as letras,
     * "você perderá acesso ao final do período pago".
     *
     * Agora a linha continua `ATIVA` com `renovacaoAutomatica: false` até
     * `periodoFim`, e `assinaturaVigente` a vence quando a data chega. Sem
     * período pago pela frente — plano gratuito, ou assinatura que nunca
     * chegou a ter data — não há o que preservar e ela encerra na hora.
     */
    // Só ATIVA tem período pago para preservar; PENDENTE nunca pagou e
    // encerra na hora, mesmo que alguma data tenha sido gravada nela.
    const aindaPago =
      assinatura.status === 'ATIVA' &&
      assinatura.periodoFim !== null &&
      assinatura.periodoFim > new Date()

    return prisma.assinatura.update({
      where: { id },
      data: aindaPago
        ? { renovacaoAutomatica: false }
        : { status: 'CANCELADA', renovacaoAutomatica: false },
      include: { plano: true },
    })
  }

  async handleWebhookAssinatura(preapprovalId: string) {
    let preapproval: Awaited<ReturnType<typeof mpPreApproval.get>>
    try {
      preapproval = await mpPreApproval.get({ id: preapprovalId })
    } catch (erro) {
      // O simulador usa um ID fictício. Só é seguro reconhecer o 404 como
      // ignorado se também não existir uma assinatura local com esse ID.
      // Uma assinatura conhecida, erro de autenticação ou falha transitória
      // continua em ERRO para o gateway reenviar a notificação.
      if ((erro as { status?: number })?.status === 404) {
        const existente = await prisma.assinatura.findUnique({
          where: { mpPreapprovalId: preapprovalId },
        })
        if (!existente) {
          throw new WebhookIgnoradoError(`Preapproval ${preapprovalId} inexistente no gateway e no VIU`)
        }
      }
      throw erro
    }
    const novoStatus = MP_STATUS_MAP[preapproval.status ?? ''] ?? 'PENDENTE'

    const assinatura = await prisma.assinatura.findUnique({
      where: { mpPreapprovalId: preapprovalId },
      include: { plano: true },
    })
    // A criação no gateway antecede a gravação local. Não descarte um
    // recurso real que chegou antes de essa gravação terminar.
    if (!assinatura) throw new Error(`Preapproval ${preapprovalId} ainda não vinculado ao VIU`)

    /*
     * Valor/moeda do preapproval conferidos contra o plano antes de ativar:
     * assinatura autorizada por outro valor não vira acesso ao plano cheio.
     * Divergência é IGNORADO (retentar não muda o valor), não erro 500.
     */
    if (novoStatus === 'ATIVA') {
      const recorrente = (preapproval as any).auto_recurring
      const moeda = recorrente?.currency_id
      if (moeda && moeda !== 'BRL') {
        throw new WebhookIgnoradoError(
          `Preapproval ${preapprovalId} autorizado em ${moeda}, esperado BRL`,
        )
      }
      const valorGateway = Math.round(Number(recorrente?.transaction_amount ?? NaN) * 100)
      if (Number.isFinite(valorGateway) && valorGateway !== assinatura.plano.precoMensal) {
        throw new WebhookIgnoradoError(
          `Preapproval ${preapprovalId} autorizado com valor ${valorGateway} centavos, ` +
            `esperado ${assinatura.plano.precoMensal} (plano ${assinatura.planoId})`,
        )
      }
    }

    // Skip invalid transitions silently (idempotent webhook handling)
    const allowed = ASSINATURA_TRANSITIONS[assinatura.status] ?? []
    if (novoStatus !== assinatura.status && !allowed.includes(novoStatus)) {
      console.warn(`[assinatura] transição ignorada: ${assinatura.status} → ${novoStatus} (id=${assinatura.id})`)
      return
    }

    const agora = new Date()
    const updateData: any = { status: novoStatus }
    if (novoStatus === 'ATIVA') {
      /*
       * Renovar estende a partir do fim do período pago (ou de agora, se já
       * venceu) — e webhook duplicado de uma assinatura já ativa com período
       * pela frente não estende de novo. Antes, cada evento `authorized`
       * repetido empurrava o periodoFim mais 30 dias.
       */
      const fimAtual = assinatura.periodoFim
      const jaAtivaComPeriodo =
        assinatura.status === 'ATIVA' &&
        fimAtual !== null &&
        fimAtual.getTime() > agora.getTime() + 24 * 60 * 60 * 1000
      if (jaAtivaComPeriodo) return
      const base = fimAtual && fimAtual > agora ? fimAtual : agora
      updateData.periodoInicio = assinatura.periodoInicio ?? agora
      updateData.periodoFim = new Date(base.getTime() + 30 * 24 * 60 * 60 * 1000)
      updateData.renovacaoAutomatica = true
    }

    /*
     * CAS no status lido (+ periodoFim, quando é renovação de ATIVA): dois
     * webhooks simultâneos não aplicam os dois, nem notificam duas vezes.
     */
    const { count } = await prisma.assinatura.updateMany({
      where: {
        id: assinatura.id,
        status: assinatura.status,
        ...(novoStatus === 'ATIVA' && assinatura.status === 'ATIVA'
          ? { periodoFim: assinatura.periodoFim }
          : {}),
      },
      data: updateData,
    })
    if (count === 0) return

    const nomePlano = assinatura.plano.nome
    if (novoStatus === 'ATIVA' && assinatura.status !== 'ATIVA') {
      notificacaoService.dispatch(
        assinatura.usuarioId,
        'ASSINATURA_RENOVADA',
        'Assinatura ativada ✅',
        `Sua assinatura do plano ${nomePlano} está ativa e válida por 30 dias.`,
        { entidadeTipo: 'ASSINATURA', entidadeId: assinatura.id },
      )
    } else if (novoStatus === 'CANCELADA' && assinatura.status !== 'CANCELADA') {
      notificacaoService.dispatch(
        assinatura.usuarioId,
        'ASSINATURA_CANCELADA',
        'Assinatura cancelada',
        `Sua assinatura do plano ${nomePlano} foi cancelada.`,
        { entidadeTipo: 'ASSINATURA', entidadeId: assinatura.id },
      )
    } else if (novoStatus === 'PAUSADA' && assinatura.status !== 'PAUSADA') {
      notificacaoService.dispatch(
        assinatura.usuarioId,
        'ASSINATURA_PAUSADA',
        'Assinatura pausada',
        `Sua assinatura do plano ${nomePlano} foi pausada.`,
        { entidadeTipo: 'ASSINATURA', entidadeId: assinatura.id },
      )
    }
  }

  /*
   * Mesmo dedup do webhook de pagamento: antes, assinatura não tinha
   * WebhookLog nenhum e evento duplicado reaplicava período/notificação.
   * Falha propaga para o controller responder 500 e o MP retentar.
   */
  async processarWebhookAssinatura(
    externalId: string,
    preapprovalId: string,
    payload: unknown,
  ) {
    return processarWebhookComDedup(externalId, 'preapproval', payload, () =>
      this.handleWebhookAssinatura(preapprovalId),
    )
  }
}

const _svc = new AssinaturaService()
export const getMinhaAssinatura = (...args: Parameters<AssinaturaService['getMinhaAssinatura']>) => _svc.getMinhaAssinatura(...args)
export const criarAssinatura = (...args: Parameters<AssinaturaService['criarAssinatura']>) => _svc.criarAssinatura(...args)
export const assinarPlanoGratuito = (...args: Parameters<AssinaturaService['assinarPlanoGratuito']>) => _svc.assinarPlanoGratuito(...args)
export const cancelarAssinatura = (...args: Parameters<AssinaturaService['cancelarAssinatura']>) => _svc.cancelarAssinatura(...args)
export const handleWebhookAssinatura = (...args: Parameters<AssinaturaService['handleWebhookAssinatura']>) => _svc.handleWebhookAssinatura(...args)
export const processarWebhookAssinatura = (...args: Parameters<AssinaturaService['processarWebhookAssinatura']>) => _svc.processarWebhookAssinatura(...args)
