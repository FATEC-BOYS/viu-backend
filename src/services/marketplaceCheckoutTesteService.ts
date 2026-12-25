import { createHmac, timingSafeEqual } from 'node:crypto'
import prisma from '../database/client.js'
import { env } from '../config/env.js'
import { decifrarCredencial, renovarMarketplaceSeNecessario } from './mercadoPagoMarketplaceService.js'
import { RecusaDeRegra } from '../utils/recusaDeRegra.js'

const API = 'https://api.mercadopago.com'
const prefixo = 'viu-staging:'
const idMp = /^\d{1,20}$/
const projetoValido = /^[a-zA-Z0-9_-]{1,100}$/
const indisponivel = () => new RecusaDeRegra('Checkout de teste indisponível.')
export function checkoutTesteAtivo() {
  return process.env.RAILWAY_ENVIRONMENT_NAME === 'staging' &&
    env.MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO && env.MP_MARKETPLACE_OAUTH_ATIVO &&
    env.MP_MARKETPLACE_MODO_TESTE &&
    idMp.test(env.MP_MARKETPLACE_TEST_SELLER_ID) && idMp.test(env.MP_MARKETPLACE_TEST_BUYER_ID) &&
    env.MP_MARKETPLACE_TEST_SELLER_ID !== env.MP_MARKETPLACE_TEST_BUYER_ID &&
    !!env.MP_MARKETPLACE_CHECKOUT_WEBHOOK_SECRET &&
    !!env.MP_MARKETPLACE_CHECKOUT_FRONTEND_URL
}

function exigirTeste() { if (!checkoutTesteAtivo()) throw indisponivel() }

class MpHttpErro extends Error {
  readonly status: number
  constructor(status: number) {
    super('Mercado Pago recusou a operação de teste.')
    this.status = status
  }
}

function categoriaConsulta(erro: unknown) {
  if (erro instanceof MpHttpErro && Number.isInteger(erro.status) && erro.status >= 400 && erro.status <= 599) {
    return 'http_' + erro.status
  }
  if (erro instanceof Error && (erro.name === 'TimeoutError' || erro.name === 'AbortError')) return 'tempo_esgotado'
  return 'consulta_indisponivel'
}

async function mp(path: string, access: string, body?: unknown) {
  const resposta = await fetch(API + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + access, Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!resposta.ok) throw new MpHttpErro(resposta.status)
  const resultado: unknown = await resposta.json()
  if (!resultado || typeof resultado !== 'object' || Array.isArray(resultado)) {
    throw new Error('Resposta inválida do Mercado Pago no ambiente de teste.')
  }
  return resultado as Record<string, unknown>
}

async function acessoVendedor(designerId: string) {
  exigirTeste()
  await renovarMarketplaceSeNecessario(designerId)
  const v = await prisma.mercadoPagoVinculo.findUnique({ where: { usuarioId: designerId } })
  if (!v || !v.modoTeste || v.mpUserId !== env.MP_MARKETPLACE_TEST_SELLER_ID || v.expiraEm <= new Date()) throw indisponivel()
  const access = decifrarCredencial(v.accessTokenCifrado, `access:${designerId}:${v.mpUserId}`)
  // Confirma a identidade fictícia diretamente com o provedor antes de qualquer preferência.
  const conta = await mp('/users/me', access)
  if (String(conta?.id) !== v.mpUserId || !Array.isArray(conta?.tags) ||
      !conta.tags.includes('test_user') || conta.site_id !== 'MLB') throw indisponivel()
  return access
}

function linkSeguro(valor: unknown): string {
  if (typeof valor !== 'string') throw indisponivel()
  const url = new URL(valor)
  if (url.protocol !== 'https:' || !['www.mercadopago.com.br', 'sandbox.mercadopago.com.br'].includes(url.hostname) ||
      url.port || url.username || url.password || !url.pathname.startsWith('/checkout/')) throw indisponivel()
  return url.toString()
}

function retorno(projetoId: string) {
  const f = new URL(env.MP_MARKETPLACE_CHECKOUT_FRONTEND_URL)
  const b = new URL(env.MP_MARKETPLACE_REDIRECT_URI)
  if (f.protocol !== 'https:' || !f.hostname.endsWith('.vercel.app') || f.username || f.password ||
      b.protocol !== 'https:' || !b.hostname.includes('staging')) throw indisponivel()
  const url = new URL('/projetos/' + encodeURIComponent(projetoId), f)
  return { url: url.toString(), webhook: new URL('/marketplace/mercado-pago/checkout-teste/webhook', b).toString() }
}

async function projetoPermitido(projetoId: string, usuarioId: string, tipo: string) {
  if (!projetoValido.test(projetoId)) throw indisponivel()
  const p = await prisma.projeto.findUnique({ where: { id: projetoId } })
  if (!p || !((tipo === 'CLIENTE' && p.clienteId === usuarioId) || (tipo === 'DESIGNER' && p.designerId === usuarioId))) throw indisponivel()
  return p
}

function contextoAtual(c: { valor: number; vendedorMpId: string; compradorMpId: string }, orcamento: number | null) {
  return c.valor === orcamento && c.vendedorMpId === env.MP_MARKETPLACE_TEST_SELLER_ID &&
    c.compradorMpId === env.MP_MARKETPLACE_TEST_BUYER_ID
}

export async function statusCheckoutTeste(projetoId: string, usuarioId: string, tipo: string) {
  if (!checkoutTesteAtivo()) return { disponivel: false, status: undefined }
  const p = await projetoPermitido(projetoId, usuarioId, tipo)
  const v = await prisma.mercadoPagoVinculo.findUnique({ where: { usuarioId: p.designerId }, select: { modoTeste: true, mpUserId: true } })
  const c = await prisma.marketplaceCheckoutTeste.findUnique({ where: { projetoId } })
  if (c && (c.designerId !== p.designerId || c.clienteId !== p.clienteId)) throw indisponivel()
  if (!c && (v?.modoTeste !== true || v.mpUserId !== env.MP_MARKETPLACE_TEST_SELLER_ID || !p.orcamento || p.orcamento < 100 || p.orcamento > 10000)) return { disponivel: false, status: undefined }
  const status = c?.status === 'ABERTO' && (!contextoAtual(c, p.orcamento) || !c.checkoutUrl || !c.preferenceId) ? 'REVISAR' :
    c?.status === 'ABERTO' && c.expiraEm <= new Date() ? 'EXPIRADO' : c?.status ?? 'NOVO'
  return { disponivel: true, status, valor: c?.valor ?? p.orcamento,
    podePagar: tipo === 'CLIENTE' && (!c || status === 'ABERTO' || status === 'EXPIRADO') &&
      v?.modoTeste === true && v.mpUserId === env.MP_MARKETPLACE_TEST_SELLER_ID,
    expiraEm: c?.expiraEm ?? null }
}

async function tentativas(projetoId: string, access: string) {
  const referencia = prefixo + projetoId
  const busca = await mp('/v1/payments/search?external_reference=' + encodeURIComponent(referencia) + '&limit=50', access)
  const total = (busca.paging as { total?: unknown } | undefined)?.total
  if (!Array.isArray(busca.results) || total !== busca.results.length) throw indisponivel()
  return busca.results
}

export async function criarCheckoutTeste(projetoId: string, usuarioId: string, tipo: string) {
  exigirTeste()
  if (tipo !== 'CLIENTE') throw indisponivel()
  const p = await projetoPermitido(projetoId, usuarioId, tipo)
  if (!p.orcamento || !Number.isSafeInteger(p.orcamento) || p.orcamento < 100 || p.orcamento > 10000) {
    throw new RecusaDeRegra('Para o piloto, use orçamento entre R$ 1 e R$ 100 fictícios.')
  }
  const urls = retorno(p.id)
  const access = await acessoVendedor(p.designerId)
  const existente = await prisma.marketplaceCheckoutTeste.findUnique({ where: { projetoId } })
  const expiraEm = new Date(Date.now() + 30 * 60 * 1000)
  if (existente) {
    if (!contextoAtual(existente, p.orcamento) || !existente.preferenceId || existente.clienteId !== usuarioId || existente.designerId !== p.designerId || existente.status !== 'ABERTO' || existente.pagamentoMpId !== null || !existente.checkoutUrl) throw indisponivel()
    if (existente.expiraEm > new Date()) return { url: linkSeguro(existente.checkoutUrl) }
    const anteriores = await tentativas(projetoId, access)
    if (!anteriores.every(item => item?.external_reference === prefixo + projetoId &&
        item.live_mode === false && String(item.collector_id) === existente.vendedorMpId &&
        (item.status === 'rejected' || item.status === 'cancelled'))) throw indisponivel()
    // Reserva atômica apenas após expiração. Nunca reabra uma preferência ainda em análise.
    const reserva = await prisma.marketplaceCheckoutTeste.updateMany({
      where: { projetoId, status: 'ABERTO', preferenceId: existente.preferenceId,
        expiraEm: existente.expiraEm, pagamentoMpId: null, valor: p.orcamento,
        designerId: p.designerId, clienteId: usuarioId },
      data: { status: 'CRIANDO', checkoutUrl: null, expiraEm },
    })
    if (reserva.count !== 1) throw indisponivel()
  } else try {
    await prisma.marketplaceCheckoutTeste.create({ data: { projetoId, designerId: p.designerId, clienteId: p.clienteId,
      vendedorMpId: env.MP_MARKETPLACE_TEST_SELLER_ID, compradorMpId: env.MP_MARKETPLACE_TEST_BUYER_ID,
      valor: p.orcamento, expiraEm, status: 'CRIANDO' } })
  } catch (erro) {
    if ((erro as { code?: string })?.code === 'P2002') throw new RecusaDeRegra('Já existe um checkout de teste para este projeto.')
    throw erro
  }
  // A reserva única é persistida ANTES da chamada externa. Se o resultado for ambíguo,
  // não criamos outra preferência automaticamente.
  try {
    const pref = await mp('/checkout/preferences', access, {
      items: [{ id: p.id, title: 'VIU - Projeto de TESTE', quantity: 1, currency_id: 'BRL', unit_price: p.orcamento / 100 }],
      external_reference: prefixo + p.id, marketplace_fee: 0,
      back_urls: { success: urls.url, pending: urls.url, failure: urls.url },
      notification_url: urls.webhook, expires: true,
      expiration_date_from: new Date().toISOString(), expiration_date_to: expiraEm.toISOString(),
    })
    if (typeof pref?.id !== 'string' || !pref.id || String(pref.collector_id) !== env.MP_MARKETPLACE_TEST_SELLER_ID) throw indisponivel()
    const url = linkSeguro(pref.init_point)
    await prisma.marketplaceCheckoutTeste.update({ where: { projetoId }, data: { status: 'ABERTO', preferenceId: pref.id, checkoutUrl: url } })
    return { url }
  } catch {
    await prisma.marketplaceCheckoutTeste.updateMany({ where: { projetoId, status: 'CRIANDO' }, data: { status: 'REVISAR' } })
    throw new RecusaDeRegra('Checkout de teste não confirmado. Não tente gerar outra cobrança para este projeto.')
  }
}

export function assinaturaCheckoutTeste(sig: string, requestId: string, paymentId: string, agora = Date.now()) {
  if (!checkoutTesteAtivo() || !requestId || !idMp.test(paymentId)) return false
  const partes = Object.fromEntries(sig.split(',').map(p => p.trim().split('=')))
  const { ts, v1 } = partes
  if (!ts || !/^\d{10,13}$/.test(ts) || !v1 || !/^[a-f0-9]{64}$/i.test(v1)) return false
  const n = Number(ts)
  if (Math.abs(agora - (n > 1e12 ? n : n * 1000)) > 600000) return false
  const calculada = createHmac('sha256', env.MP_MARKETPLACE_CHECKOUT_WEBHOOK_SECRET).update(`id:${paymentId};request-id:${requestId};ts:${ts};`).digest()
  return timingSafeEqual(calculada, Buffer.from(v1, 'hex'))
}

export function pagamentoTesteConfere(payment: any, c: { projetoId: string; vendedorMpId: string; compradorMpId: string; valor: number }, paymentId: string) {
  return String(payment?.id) === paymentId && payment?.live_mode === false &&
    String(payment?.collector_id) === c.vendedorMpId && String(payment?.payer?.id) === c.compradorMpId &&
    payment?.currency_id === 'BRL' && typeof payment?.transaction_amount === 'number' &&
    payment.transaction_amount === c.valor / 100 && (payment.transaction_amount_refunded ?? 0) === 0 &&
    payment?.external_reference === prefixo + c.projetoId
}

export async function reconciliarCheckoutTeste(paymentId: string, esperado?: string) {
  exigirTeste()
  if (!idMp.test(paymentId)) return 'ignorado'
  const vinculo = await prisma.mercadoPagoVinculo.findUnique({ where: { mpUserId: env.MP_MARKETPLACE_TEST_SELLER_ID } })
  if (!vinculo) throw indisponivel()
  const access = await acessoVendedor(vinculo.usuarioId)
  const payment = await mp('/v1/payments/' + paymentId, access)
  const referencia = payment?.external_reference
  if (typeof referencia !== 'string' || !referencia.startsWith(prefixo)) return 'ignorado'
  const projetoId = referencia.slice(prefixo.length)
  if (!projetoValido.test(projetoId) || (esperado && projetoId !== esperado)) return 'ignorado'
  const c = await prisma.marketplaceCheckoutTeste.findUnique({ where: { projetoId } })
  if (!c || !c.preferenceId || c.designerId !== vinculo.usuarioId || !pagamentoTesteConfere(payment, c, paymentId)) return 'ignorado'
  if (payment.status !== 'approved') return 'ignorado'
  const projeto = await prisma.projeto.findUnique({ where: { id: projetoId } })
  if (!projeto || projeto.designerId !== c.designerId || projeto.clienteId !== c.clienteId ||
      !contextoAtual(c, projeto.orcamento)) return 'revisar'
  const orderId = String((payment.order as { id?: unknown } | undefined)?.id)
  if (!idMp.test(orderId)) return 'revisar'
  const ordem = await mp('/merchant_orders/' + orderId, access)
  if (String(ordem.id) !== orderId || ordem.preference_id !== c.preferenceId || ordem.cancelled === true ||
      ordem.canceled === true || !Array.isArray(ordem.payments) ||
      !ordem.payments.some(item => String(item?.id) === paymentId)) return 'revisar'
  // CAS impede que dois pagamentos/notificações alterem o resultado do mesmo projeto.
  const { count } = await prisma.marketplaceCheckoutTeste.updateMany({
    where: { projetoId, preferenceId: c.preferenceId, status: 'ABERTO', pagamentoMpId: null },
    data: { status: 'APROVADO', pagamentoMpId: paymentId, checkoutUrl: null },
  })
  if (count) return 'aprovado'
  const atualizado = await prisma.marketplaceCheckoutTeste.findUnique({ where: { projetoId } })
  return atualizado?.pagamentoMpId === paymentId ? 'duplicado' : 'revisar'
}

type RegistroTeste = (resumo: { pagamentos: string[]; pedido: string; preferencia: string }) => void

async function diagnosticarTentativa(projetoId: string, access: string, resultados: unknown[], registrar: RegistroTeste) {
  // Somente categorias fixas. Nunca registrar payload, URLs, identificadores ou mensagens do provedor.
  const pagamentos = resultados.map(item => {
    const p = item as { external_reference?: unknown; status?: unknown; status_detail?: unknown }
    if (p?.external_reference !== prefixo + projetoId) return 'referencia_divergente'
    switch (p.status) {
      case 'approved': case 'pending': case 'in_process': case 'cancelled': case 'refunded': case 'charged_back':
        return p.status
      case 'rejected':
        switch (p.status_detail) {
          case 'cc_rejected_bad_filled_security_code': case 'cc_rejected_high_risk':
          case 'cc_rejected_insufficient_amount': case 'cc_rejected_other_reason':
          case 'cc_rejected_max_attempts': case 'cc_rejected_duplicated_payment':
            return p.status_detail
          default: return 'rejected'
        }
      default: return 'outro'
    }
  })
  let pedido = 'consulta_indisponivel'
  let preferencia = 'consulta_indisponivel'
  try {
    const c = await prisma.marketplaceCheckoutTeste.findUnique({ where: { projetoId } })
    if (c?.preferenceId) {
      const preferenceId = c.preferenceId
      const consultarPedido = async () => {
        try {
          const busca = await mp('/merchant_orders/search?preference_id=' + encodeURIComponent(preferenceId), access)
          if (!Array.isArray(busca.elements)) return 'resposta_invalida'
          const ordens = busca.elements.filter(o => o?.preference_id === preferenceId)
          if (!busca.elements.length) return 'sem_pedido'
          if (!ordens.length) return 'preferencia_divergente'
          if (ordens.some(o => Array.isArray(o.payments) && o.payments.length)) return 'com_pagamento'
          return ordens.every(o => Array.isArray(o.payments)) ? 'sem_pagamento' : 'resposta_invalida'
        } catch (erro) { return categoriaConsulta(erro) }
      }
      const consultarPreferencia = async () => {
        try {
          const pref = await mp('/checkout/preferences/' + encodeURIComponent(preferenceId), access)
          if (!Array.isArray(pref.items)) return 'resposta_invalida'
          const item = pref.items[0]
          return String(pref.id) === preferenceId && String(pref.collector_id) === c.vendedorMpId &&
            pref.external_reference === prefixo + projetoId && pref.items.length === 1 &&
            item?.currency_id === 'BRL' && item?.quantity === 1 && item?.unit_price === c.valor / 100
            ? 'confere' : 'divergente'
        } catch (erro) { return categoriaConsulta(erro) }
      }
      const [pedidoConsultado, preferenciaConsultada] = await Promise.all([consultarPedido(), consultarPreferencia()])
      pedido = pedidoConsultado
      preferencia = preferenciaConsultada
    }
  } catch (erro) {
    pedido = categoriaConsulta(erro)
    preferencia = categoriaConsulta(erro)
  }
  registrar({ pagamentos, pedido, preferencia })
}

// Consulta explícita. Não cria preferências nem aceita IDs enviados pelo navegador.
export async function conferirCheckoutTeste(projetoId: string, usuarioId: string, tipo: string, registrar?: RegistroTeste) {
  exigirTeste()
  const atual = await statusCheckoutTeste(projetoId, usuarioId, tipo)
  if (atual.status !== 'ABERTO' && atual.status !== 'EXPIRADO') return atual
  const p = await projetoPermitido(projetoId, usuarioId, tipo)
  const access = await acessoVendedor(p.designerId)
  const referencia = prefixo + projetoId
  const resultados = await tentativas(projetoId, access)
  if (registrar && !resultados.some(item => item?.status === 'approved')) {
    await diagnosticarTentativa(projetoId, access, resultados, registrar)
  }
  const aprovados = resultados.filter(item => item?.external_reference === referencia && item.status === 'approved')
  async function revisar() {
    await prisma.marketplaceCheckoutTeste.updateMany({
      where: { projetoId, status: 'ABERTO', pagamentoMpId: null },
      data: { status: 'REVISAR', checkoutUrl: null },
    })
    return statusCheckoutTeste(projetoId, usuarioId, tipo)
  }
  if (aprovados.length > 1) return revisar()
  if (aprovados.length === 1) {
    const resultado = await reconciliarCheckoutTeste(String(aprovados[0].id), projetoId)
    if (resultado !== 'aprovado' && resultado !== 'duplicado') return revisar()
  }
  return statusCheckoutTeste(projetoId, usuarioId, tipo)
}
