import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import prisma from '../database/client.js'
import { env } from '../config/env.js'
import { modoMarketplace } from '../utils/mercadoPagoModo.js'
import { RecusaDeRegra } from '../utils/recusaDeRegra.js'
import { decifrarCredencial, renovarMarketplaceSeNecessario } from './mercadoPagoMarketplaceService.js'

const API = 'https://api.mercadopago.com'
const PREFIXO = 'viu:marketplace:pix:'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ID_MP = /^\d{1,20}$/
type Resposta = Record<string, unknown>
const recusar = () => new RecusaDeRegra('Pix marketplace indisponível. Confira o vínculo do designer.')

// Somente novos pagamentos dependem da flag. Notificações e estornos de
// pagamentos existentes continuam conciliáveis depois que a flag é desligada.
export function pixMarketplaceAtivo() {
  return process.env.RAILWAY_ENVIRONMENT_NAME === 'production' &&
    modoMarketplace(env, process.env.RAILWAY_ENVIRONMENT_NAME) === 'producao' &&
    env.COBRANCA_ATIVA && env.MP_MARKETPLACE_PIX_ATIVO &&
    !!env.MP_MARKETPLACE_PIX_WEBHOOK_SECRET && !!env.API_PUBLIC_URL
}

async function chamarMp(path: string, token: string, options?: { body?: unknown; chave?: string }): Promise<Resposta> {
  let response: Response
  try {
    response = await fetch(API + path, {
      method: options ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: 'Bearer ' + token, Accept: 'application/json',
        ...(options ? { 'Content-Type': 'application/json', 'X-Idempotency-Key': options.chave! } : {}),
      },
      ...(options ? { body: JSON.stringify(options.body) } : {}),
    })
  } catch { throw new Error('Mercado Pago indisponível.') }
  // O corpo de erro pode conter dados pessoais ou credenciais.
  if (!response.ok) throw new Error('Mercado Pago recusou a operação.')
  const dados: unknown = await response.json().catch(() => null)
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) throw new Error('Resposta inválida do Mercado Pago.')
  return dados as Resposta
}

async function tokenDoVendedor(designerId: string, vendedorEsperado?: string) {
  await renovarMarketplaceSeNecessario(designerId)
  const vinculo = await prisma.mercadoPagoVinculo.findUnique({ where: { usuarioId: designerId } })
  if (!vinculo || vinculo.modoTeste || vinculo.requerReconexao || vinculo.expiraEm <= new Date() ||
      (vendedorEsperado && vinculo.mpUserId !== vendedorEsperado) || !ID_MP.test(vinculo.mpUserId)) throw recusar()
  return { id: vinculo.mpUserId, token: decifrarCredencial(vinculo.accessTokenCifrado, `access:${designerId}:${vinculo.mpUserId}`) }
}

function identidadePagamentoConfere(p: Resposta, tentativa: {
  id: string; vendedorMpId: string; valor: number; taxaPlataforma: number; mpPaymentId?: string | null
}) {
  const id = String(p.id ?? '')
  const centavos = typeof p.transaction_amount === 'number' ? Math.round(p.transaction_amount * 100) : NaN
  return ID_MP.test(id) && (!tentativa.mpPaymentId || tentativa.mpPaymentId === id) &&
    p.live_mode === true && p.payment_method_id === 'pix' &&
    String(p.collector_id) === tentativa.vendedorMpId && p.currency_id === 'BRL' &&
    Number.isSafeInteger(centavos) && centavos === tentativa.valor &&
    p.external_reference === PREFIXO + tentativa.id
}

// O MP pode informar a comissão no campo direto ou em fee_details. Só uma
// confirmação com a taxa esperada autoriza marcar um pagamento como aprovado.
function taxaMarketplaceConfere(p: Resposta, esperada: number) {
  const valores: unknown[] = []
  if (p.application_fee != null) valores.push(p.application_fee)
  let detalhesAplicacao = 0
  if (Array.isArray(p.fee_details)) {
    for (const item of p.fee_details) {
      if (item && typeof item === 'object' && item.type === 'application_fee') {
        detalhesAplicacao++
        valores.push(item.amount)
      }
    }
  }
  if (detalhesAplicacao > 1) return false
  const exige = p.status === 'approved'
  if (!valores.length) return !exige || esperada === 0
  return valores.every(valor => {
    if (typeof valor !== 'number' && !(typeof valor === 'string' && /^\d+(\.\d{1,2})?$/.test(valor))) return false
    const numero = Number(valor)
    const centavos = Math.round(numero * 100)
    return Number.isFinite(numero) && Number.isSafeInteger(centavos) && Math.abs(numero * 100 - centavos) < 0.000001 && numero >= 0 &&
      (centavos === esperada || (!exige && centavos === 0))
  })
}

export function pagamentoMarketplaceConfere(p: Resposta, tentativa: {
  id: string; vendedorMpId: string; valor: number; taxaPlataforma: number; mpPaymentId?: string | null
}) {
  return identidadePagamentoConfere(p, tentativa) && taxaMarketplaceConfere(p, tentativa.taxaPlataforma)
}

// O manifesto usa o data.id da URL. Nunca confie no corpo para confirmar uma venda.
export function assinaturaPixMarketplaceValida(sig: string, requestId: string, id: string, agora = Date.now()) {
  if (!env.MP_MARKETPLACE_PIX_WEBHOOK_SECRET || !ID_MP.test(id) || !requestId || requestId.length > 200) return false
  const partes = Object.fromEntries(sig.split(',').map(p => p.trim().split('=')))
  const { ts, v1 } = partes
  if (!ts || !/^\d{10,13}$/.test(ts) || !v1 || !/^[a-f0-9]{64}$/i.test(v1)) return false
  const numero = Number(ts)
  if (Math.abs(agora - (numero > 1e12 ? numero : numero * 1000)) > 600000) return false
  const esperado = createHmac('sha256', env.MP_MARKETPLACE_PIX_WEBHOOK_SECRET)
    .update(`id:${id};request-id:${requestId};ts:${ts};`).digest()
  return timingSafeEqual(esperado, Buffer.from(v1, 'hex'))
}

// Chamado tanto após o POST quanto após um GET autenticado no provedor.
// O lock da fatura serializa aprovação, cancelamento e reentregas.
export async function aplicarPagamentoMarketplace(p: Resposta) {
  const ref = p.external_reference
  if (typeof ref !== 'string' || !ref.startsWith(PREFIXO)) return 'ignorado'
  const id = ref.slice(PREFIXO.length)
  if (!UUID.test(id)) return 'ignorado'
  const inicial = await prisma.marketplacePix.findUnique({ where: { id } })
  if (!inicial || !identidadePagamentoConfere(p, inicial)) return 'ignorado'
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "faturas" WHERE "id" = ${inicial.faturaId} FOR UPDATE`
    const atual = await tx.marketplacePix.findUnique({ where: { id } })
    const fatura = await tx.fatura.findUnique({ where: { id: inicial.faturaId } })
    if (!atual || !fatura || !fatura.recebimentoDireto || fatura.valor !== atual.valor ||
        fatura.taxaPlataforma !== atual.taxaPlataforma || !identidadePagamentoConfere(p, atual)) return 'ignorado'
    if (atual.status === 'ESTORNADO') return 'duplicado'
    const paymentId = String(p.id)
    if (!taxaMarketplaceConfere(p, atual.taxaPlataforma)) {
      await tx.marketplacePix.update({ where: { id }, data: { status: 'REVISAR', mpPaymentId: paymentId } })
      return 'revisar'
    }
    const devolvido = typeof p.transaction_amount_refunded === 'number'
      ? Math.round(p.transaction_amount_refunded * 100) : 0
    if (p.status === 'refunded' && devolvido >= atual.valor && fatura.status === 'PAGA') {
      await tx.marketplacePix.update({ where: { id }, data: { status: 'ESTORNADO', mpPaymentId: paymentId, qrCode: null, qrCodeText: null } })
      await tx.fatura.update({ where: { id: fatura.id }, data: { status: 'ESTORNADA' } })
      return 'estornado'
    }
    if (atual.status === 'REVISAR') return 'revisar'
    if (devolvido > 0 || p.status === 'charged_back' || p.status === 'refunded') {
      await tx.marketplacePix.update({ where: { id }, data: { status: 'REVISAR', mpPaymentId: paymentId } })
      return 'revisar'
    }
    if (p.status === 'approved') {
      if (fatura.status === 'PAGA' && atual.status === 'APROVADO') return 'duplicado'
      if (fatura.status !== 'PENDENTE' || ['CANCELADO', 'REJEITADO'].includes(atual.status)) {
        await tx.marketplacePix.update({ where: { id }, data: { status: 'REVISAR', mpPaymentId: paymentId } })
        return 'revisar'
      }
      await tx.marketplacePix.update({ where: { id }, data: { status: 'APROVADO', mpPaymentId: paymentId, qrCode: null, qrCodeText: null } })
      await tx.fatura.update({ where: { id: fatura.id }, data: { status: 'PAGA', dataPagamento: new Date() } })
      // O provedor já divide os valores. Nenhum crédito sacável é criado no VIU.
      return 'aprovado'
    }
    if (atual.status === 'APROVADO' || ['CANCELADO', 'REJEITADO'].includes(atual.status)) return 'duplicado'
    const status = p.status === 'pending' ? 'PENDENTE' : p.status === 'in_process' ? 'PROCESSANDO'
      : p.status === 'rejected' ? 'REJEITADO' : p.status === 'cancelled' ? 'CANCELADO' : 'REVISAR'
    await tx.marketplacePix.update({ where: { id }, data: { status, mpPaymentId: paymentId } })
    return status.toLowerCase()
  })
}

export async function criarPixMarketplace(faturaId: string, usuarioId: string, cpf: string) {
  if (!pixMarketplaceAtivo()) throw recusar()
  const f = await prisma.fatura.findUnique({
    where: { id: faturaId }, include: { cliente: { select: { nome: true, email: true } } },
  })
  if (!f || !f.recebimentoDireto || f.clienteId !== usuarioId || f.status !== 'PENDENTE' ||
      !Number.isSafeInteger(f.valor) || f.valor <= 0 || !Number.isSafeInteger(f.taxaPlataforma) ||
      f.taxaPlataforma < 0 || f.taxaPlataforma >= f.valor || !/^\d{11}$/.test(cpf)) throw recusar()
  const vendedor = await tokenDoVendedor(f.designerId)
  const conta = await chamarMp('/users/me', vendedor.token)
  if (String(conta.id) !== vendedor.id || conta.site_id !== 'MLB' ||
      !Array.isArray(conta.tags) || conta.tags.includes('test_user')) throw recusar()
  const expiraEm = new Date(Date.now() + env.PIX_EXPIRACAO_HORAS * 3600000)
  const id = randomUUID()
  const reserva = await prisma.$transaction(async tx => {
    // Mesma ordem de locks da desvinculação. Impede remover o vínculo enquanto
    // a tentativa ainda está sendo reservada.
    const usuarios = await tx.$queryRaw<Array<{ ativo: boolean; tipo: string }>>`
      SELECT "ativo", "tipo" FROM "usuarios" WHERE "id" = ${f.designerId} FOR UPDATE
    `
    if (usuarios[0]?.ativo !== true || usuarios[0].tipo !== 'DESIGNER') throw recusar()
    await tx.$queryRaw`SELECT "id" FROM "faturas" WHERE "id" = ${faturaId} FOR UPDATE`
    const atual = await tx.fatura.findUnique({ where: { id: faturaId } })
    const vinculo = await tx.mercadoPagoVinculo.findUnique({ where: { usuarioId: f.designerId } })
    if (!atual || !atual.recebimentoDireto || atual.status !== 'PENDENTE' || atual.clienteId !== usuarioId ||
        atual.designerId !== f.designerId || atual.valor !== f.valor || atual.taxaPlataforma !== f.taxaPlataforma ||
        !vinculo || vinculo.modoTeste || vinculo.requerReconexao || vinculo.expiraEm <= new Date() ||
        vinculo.mpUserId !== vendedor.id) throw recusar()
    const existente = await tx.marketplacePix.findUnique({ where: { faturaId } })
    if (existente) return { existente }
    const criado = await tx.marketplacePix.create({ data: {
      id, faturaId, vendedorMpId: vendedor.id, valor: f.valor, taxaPlataforma: f.taxaPlataforma,
      chaveEstorno: randomUUID(), expiraEm, status: 'CRIANDO',
    } })
    return { criado }
  })
  if (reserva.existente) {
    const e = reserva.existente
    if (e.status === 'PENDENTE' && e.expiraEm > new Date() && e.qrCode && e.qrCodeText) {
      return { pagamentoId: e.id, qrCode: e.qrCode, qrCodeText: e.qrCodeText, expiraEm: e.expiraEm.toISOString() }
    }
    throw new RecusaDeRegra('Já existe uma tentativa de Pix. Aguarde a conciliação ou contate o suporte.')
  }
  try {
    const nome = f.cliente.nome.trim().split(/\s+/)
    const p = await chamarMp('/v1/payments', vendedor.token, { chave: id, body: {
      transaction_amount: f.valor / 100,
      ...(f.taxaPlataforma > 0 ? { application_fee: f.taxaPlataforma / 100 } : {}),
      description: 'Projeto VIU', payment_method_id: 'pix',
      external_reference: PREFIXO + id,
      notification_url: new URL('/marketplace/mercado-pago/pix/webhook', env.API_PUBLIC_URL!).toString(),
      date_of_expiration: expiraEm.toISOString(),
      payer: { email: f.cliente.email, first_name: nome[0], last_name: nome.slice(1).join(' ') || 'Cliente',
        identification: { type: 'CPF', number: cpf } },
    } })
    if (!identidadePagamentoConfere(p, reserva.criado!)) throw new Error('Resposta incompatível.')
    const resultado = await aplicarPagamentoMarketplace(p)
    if (resultado === 'ignorado' || resultado === 'revisar') throw new Error('Pagamento não conciliado.')
    const dados = (p.point_of_interaction as { transaction_data?: { qr_code?: unknown; qr_code_base64?: unknown } } | undefined)?.transaction_data
    if (resultado === 'aprovado') throw new RecusaDeRegra('Pagamento confirmado. Atualize a fatura.')
    if (typeof dados?.qr_code !== 'string' || typeof dados.qr_code_base64 !== 'string' || resultado !== 'pendente') {
      throw new Error('QR Pix indisponível.')
    }
    await prisma.marketplacePix.updateMany({ where: { id, status: 'PENDENTE' },
      data: { qrCode: dados.qr_code_base64, qrCodeText: dados.qr_code } })
    return { pagamentoId: id, qrCode: dados.qr_code_base64, qrCodeText: dados.qr_code, expiraEm: expiraEm.toISOString() }
  } catch (erro) {
    await prisma.marketplacePix.updateMany({ where: { id, status: { in: ['CRIANDO', 'PENDENTE'] }, qrCode: null }, data: { status: 'INCERTO' } })
    if (erro instanceof RecusaDeRegra) throw erro
    throw new RecusaDeRegra('Não foi possível confirmar o Pix. Aguarde a conciliação e contate o suporte.')
  }
}

export async function reconciliarPixMarketplace(paymentId: string, vendedorId: string) {
  if (process.env.RAILWAY_ENVIRONMENT_NAME !== 'production' || !ID_MP.test(paymentId) || !ID_MP.test(vendedorId)) return 'ignorado'
  const vinculo = await prisma.mercadoPagoVinculo.findUnique({ where: { mpUserId: vendedorId } })
  if (!vinculo || vinculo.modoTeste) {
    // Um pagamento já conhecido pode receber estorno após a desvinculação.
    // Não confirme a entrega do webhook enquanto ele precisar de conciliação.
    const conhecido = await prisma.marketplacePix.findUnique({ where: { mpPaymentId: paymentId }, select: { vendedorMpId: true } })
    if (conhecido?.vendedorMpId === vendedorId) throw new Error('Vínculo necessário para conciliação.')
    return 'ignorado'
  }
  const vendedor = await tokenDoVendedor(vinculo.usuarioId, vendedorId)
  const p = await chamarMp('/v1/payments/' + paymentId, vendedor.token)
  if (String(p.id) !== paymentId || String(p.collector_id) !== vendedorId) {
    throw new Error('Pagamento Mercado Pago incompatível com o vendedor.')
  }
  const resultado = await aplicarPagamentoMarketplace(p)
  if (resultado === 'ignorado' && typeof p.external_reference === 'string' && p.external_reference.startsWith(PREFIXO)) {
    throw new Error('Pagamento marketplace conhecido com dados divergentes.')
  }
  return resultado
}

export async function estornarPixMarketplace(faturaId: string) {
  const tentativa = await prisma.marketplacePix.findUnique({
    where: { faturaId }, include: { fatura: { select: { designerId: true } } },
  })
  if (!tentativa || !tentativa.mpPaymentId || !['APROVADO', 'ESTORNADO'].includes(tentativa.status)) throw recusar()
  if (tentativa.status === 'ESTORNADO') return false
  const vendedor = await tokenDoVendedor(tentativa.fatura.designerId, tentativa.vendedorMpId)
  const id = tentativa.mpPaymentId
  if (!ID_MP.test(id)) throw recusar()
  // Confirme a identidade antes de mover dinheiro, mesmo se o ID local estiver incorreto.
  const anterior = await chamarMp('/v1/payments/' + id, vendedor.token)
  if (!pagamentoMarketplaceConfere(anterior, tentativa)) throw recusar()
  if (anterior.status === 'refunded') {
    const resultado = await aplicarPagamentoMarketplace(anterior)
    if (resultado === 'estornado' || resultado === 'duplicado') return resultado === 'estornado'
    throw new RecusaDeRegra('Estorno em processamento. Aguarde a confirmação do Mercado Pago.')
  }
  if (anterior.status !== 'approved') throw recusar()
  // A mesma chave é reutilizada após uma resposta incerta.
  await chamarMp('/v1/payments/' + id + '/refunds', vendedor.token, { chave: tentativa.chaveEstorno, body: {} })
  const p = await chamarMp('/v1/payments/' + id, vendedor.token)
  if (!pagamentoMarketplaceConfere(p, tentativa) || p.status !== 'refunded' ||
      typeof p.transaction_amount_refunded !== 'number' ||
      Math.round(p.transaction_amount_refunded * 100) < tentativa.valor) {
    throw new RecusaDeRegra('Estorno em processamento. Aguarde a confirmação do Mercado Pago.')
  }
  const resultado = await aplicarPagamentoMarketplace(p)
  if (resultado !== 'estornado' && resultado !== 'duplicado') {
    throw new RecusaDeRegra('Estorno em processamento. Aguarde a confirmação do Mercado Pago.')
  }
  return resultado === 'estornado'
}
