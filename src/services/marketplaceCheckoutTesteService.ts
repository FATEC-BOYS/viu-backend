import { createHmac, timingSafeEqual } from 'node:crypto'
import prisma from '../database/client.js'
import { env } from '../config/env.js'
import { decifrarCredencial, renovarMarketplaceSeNecessario } from './mercadoPagoMarketplaceService.js'
import { RecusaDeRegra } from '../utils/recusaDeRegra.js'
import { ehVendedorFicticio } from '../utils/mercadoPagoContaFicticia.js'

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

async function mp(path: string, access: string, body?: unknown) {
  const resposta = await fetch(API + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + access, Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!resposta.ok) throw new Error('Mercado Pago recusou a operação de teste.')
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
  // Vínculo antigo, feito com test_token: não combina com o init_point e o
  // pagamento falharia lá na frente, sem explicação. Melhor dizer o que fazer.
  if (access.startsWith('TEST-')) {
    throw new RecusaDeRegra('Reconecte a conta Mercado Pago de teste no perfil da designer antes de gerar o checkout.')
  }
  // Confirma a identidade fictícia diretamente com o provedor antes de qualquer preferência.
  const conta = await mp('/users/me', access)
  if (!ehVendedorFicticio(conta)) throw indisponivel()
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

export async function statusCheckoutTeste(projetoId: string, usuarioId: string, tipo: string) {
  if (!checkoutTesteAtivo()) return { disponivel: false }
  const p = await projetoPermitido(projetoId, usuarioId, tipo)
  const v = await prisma.mercadoPagoVinculo.findUnique({ where: { usuarioId: p.designerId }, select: { modoTeste: true, mpUserId: true } })
  const c = await prisma.marketplaceCheckoutTeste.findUnique({ where: { projetoId } })
  if (c && (c.designerId !== p.designerId || c.clienteId !== p.clienteId)) throw indisponivel()
  if (!c && (v?.modoTeste !== true || v.mpUserId !== env.MP_MARKETPLACE_TEST_SELLER_ID || !p.orcamento || p.orcamento <= 0)) return { disponivel: false }
  return { disponivel: true, status: c?.status ?? 'NOVO', valor: c?.valor ?? p.orcamento,
    podePagar: tipo === 'CLIENTE' && (!c || (c.status === 'ABERTO' && c.expiraEm > new Date())) &&
      v?.modoTeste === true && v.mpUserId === env.MP_MARKETPLACE_TEST_SELLER_ID,
    expiraEm: c?.expiraEm ?? null }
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
  if (existente) {
    if (existente.clienteId !== usuarioId || existente.designerId !== p.designerId || existente.status !== 'ABERTO' || existente.expiraEm <= new Date() || !existente.checkoutUrl) throw indisponivel()
    return { url: linkSeguro(existente.checkoutUrl) }
  }
  const expiraEm = new Date(Date.now() + 30 * 60 * 1000)
  try {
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

/**
 * `live_mode` não entra na conta: pagamento entre contas de teste pode chegar
 * marcado como real. O que garante o piloto são o vendedor e o comprador
 * autorizados — e o vendedor já foi confirmado como `test_user`.
 */
export function pagamentoTesteConfere(payment: any, c: { projetoId: string; vendedorMpId: string; compradorMpId: string; valor: number }, paymentId: string) {
  return String(payment?.id) === paymentId &&
    String(payment?.collector_id) === c.vendedorMpId && String(payment?.payer?.id) === c.compradorMpId &&
    payment?.currency_id === 'BRL' && typeof payment?.transaction_amount === 'number' &&
    Math.round(payment.transaction_amount * 100) === c.valor &&
    payment?.external_reference === prefixo + c.projetoId
}

export async function reconciliarCheckoutTeste(paymentId: string) {
  exigirTeste()
  if (!idMp.test(paymentId)) return 'ignorado'
  const vinculo = await prisma.mercadoPagoVinculo.findUnique({ where: { mpUserId: env.MP_MARKETPLACE_TEST_SELLER_ID } })
  if (!vinculo) throw indisponivel()
  const access = await acessoVendedor(vinculo.usuarioId)
  const payment = await mp('/v1/payments/' + paymentId, access)
  const referencia = payment?.external_reference
  if (typeof referencia !== 'string' || !referencia.startsWith(prefixo)) return 'ignorado'
  const projetoId = referencia.slice(prefixo.length)
  if (!projetoValido.test(projetoId)) return 'ignorado'
  const c = await prisma.marketplaceCheckoutTeste.findUnique({ where: { projetoId } })
  if (!c || !c.preferenceId || c.designerId !== vinculo.usuarioId || !pagamentoTesteConfere(payment, c, paymentId)) return 'ignorado'
  if (payment.status !== 'approved') {
    // Vai para o log do webhook: sem o motivo, "ignorado" não diz se o cartão
    // foi recusado ou se o pagamento ainda está em análise.
    const seguro = (v: unknown) => (typeof v === 'string' && /^[a-z_]{1,60}$/.test(v) ? v : 'desconhecido')
    return `nao_aprovado:${seguro(payment.status)}:${seguro(payment.status_detail)}`
  }
  // CAS impede que dois pagamentos/notificações alterem o resultado do mesmo projeto.
  const { count } = await prisma.marketplaceCheckoutTeste.updateMany({
    where: { projetoId, status: 'ABERTO', pagamentoMpId: null },
    data: { status: 'APROVADO', pagamentoMpId: paymentId, checkoutUrl: null },
  })
  if (count) return 'aprovado'
  const atualizado = await prisma.marketplaceCheckoutTeste.findUnique({ where: { projetoId } })
  return atualizado?.pagamentoMpId === paymentId ? 'duplicado' : 'revisar'
}
