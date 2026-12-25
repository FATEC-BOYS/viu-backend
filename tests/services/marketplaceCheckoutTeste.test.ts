import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'node:crypto'
vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})
vi.mock('../../src/services/mercadoPagoMarketplaceService.js', () => ({
  renovarMarketplaceSeNecessario: vi.fn(async () => 'ignorado'),
  decifrarCredencial: vi.fn(() => 'token-ficticio'),
}))
import prisma from '../../src/database/client.js'
import { env } from '../../src/config/env.js'
import { decifrarCredencial } from '../../src/services/mercadoPagoMarketplaceService.js'
import { assinaturaCheckoutTeste, checkoutTesteAtivo, criarCheckoutTeste, pagamentoTesteConfere, reconciliarCheckoutTeste } from '../../src/services/marketplaceCheckoutTesteService.js'
const db = prisma as any
const original = { ...env }
const fake = vi.fn()
const p = { id: 'projeto-teste', clienteId: 'cliente', designerId: 'designer', orcamento: 1000 }
const conta = { id: 123, tags: ['test_user'], site_id: 'MLB' }
const v = { usuarioId: 'designer', mpUserId: '123', modoTeste: true, expiraEm: new Date(Date.now()+86400000), accessTokenCifrado: 'cifrado' }
const c = { projetoId: p.id, clienteId: p.clienteId, designerId: p.designerId, vendedorMpId: '123', compradorMpId: '456', valor: 1000, status: 'ABERTO', preferenceId: 'pref', pagamentoMpId: null }
const payment = { id: 789, collector_id: 123, payer: { id: 456 }, live_mode: false, currency_id: 'BRL', transaction_amount: 10, external_reference: 'viu-staging:projeto-teste', status: 'approved' }
const resposta = (data: unknown) => new Response(JSON.stringify(data))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('RAILWAY_ENVIRONMENT_NAME','staging')
  Object.assign(env, { MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO:true, MP_MARKETPLACE_OAUTH_ATIVO:true, MP_MARKETPLACE_MODO_TESTE:true,
    MP_MARKETPLACE_TEST_SELLER_ID:'123', MP_MARKETPLACE_TEST_BUYER_ID:'456',
    MP_MARKETPLACE_CHECKOUT_WEBHOOK_SECRET:'segredo-ficticio', MP_MARKETPLACE_CHECKOUT_FRONTEND_URL:'https://preview-teste.vercel.app',
    MP_MARKETPLACE_REDIRECT_URI:'https://backend-staging.up.railway.app/marketplace/mercado-pago/callback' })
  db.projeto.findUnique.mockReset().mockResolvedValue(p)
  db.mercadoPagoVinculo.findUnique.mockReset().mockResolvedValue(v)
  db.marketplaceCheckoutTeste.findUnique.mockReset().mockResolvedValue(null)
  db.marketplaceCheckoutTeste.create.mockReset().mockResolvedValue(c)
  db.marketplaceCheckoutTeste.updateMany.mockReset().mockResolvedValue({count:1})
  db.marketplaceCheckoutTeste.update.mockReset().mockResolvedValue(c)
  fake.mockReset()
  vi.stubGlobal('fetch',fake)
})
afterEach(() => { Object.assign(env,original); vi.unstubAllEnvs(); vi.unstubAllGlobals() })
describe('checkout fictício isolado', () => {
  it('bloqueia produção inclusive com flags ligadas', async () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME','production')
    expect(checkoutTesteAtivo()).toBe(false)
    await expect(criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).rejects.toThrow()
    expect(fake).not.toHaveBeenCalled()
  })
  it('bloqueia terceiro e designer tentando pagar', async () => {
    await expect(criarCheckoutTeste(p.id,'outro','CLIENTE')).rejects.toThrow()
    await expect(criarCheckoutTeste(p.id,p.designerId,'DESIGNER')).rejects.toThrow()
    expect(fake).not.toHaveBeenCalled()
  })
  it('recusa vendedor sem identificação fictícia do provedor', async () => {
    fake.mockResolvedValue(resposta({...conta,tags:[]}))
    await expect(criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).rejects.toThrow()
    expect(fake).toHaveBeenCalledTimes(1)
    expect(db.marketplaceCheckoutTeste.create).not.toHaveBeenCalled()
  })
  it('usa o vendedor OAuth e reserva a preferência antes da criação externa', async () => {
    fake.mockResolvedValueOnce(resposta(conta)).mockResolvedValueOnce(resposta({ id:'pref',collector_id:123,init_point:'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref' }))
    expect(await criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).toEqual({url:'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref'})
    expect(db.marketplaceCheckoutTeste.create.mock.invocationCallOrder[0]).toBeLessThan(fake.mock.invocationCallOrder[1])
    const [url,opts] = fake.mock.calls[1]
    expect(url).toBe('https://api.mercadopago.com/checkout/preferences')
    expect(opts.headers.Authorization).toBe('Bearer token-ficticio')
    expect(JSON.parse(opts.body)).toMatchObject({items:[{unit_price:10,currency_id:'BRL'}],external_reference:'viu-staging:projeto-teste',marketplace_fee:0})
    expect(db.fatura.update).not.toHaveBeenCalled()
    expect(db.ledgerEntry.create).not.toHaveBeenCalled()
  })
  it('recusa outra tentativa após reserva concorrente', async () => {
    fake.mockResolvedValueOnce(resposta(conta))
    db.marketplaceCheckoutTeste.create.mockRejectedValue({code:'P2002'})
    await expect(criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).rejects.toThrow()
    expect(fake).toHaveBeenCalledTimes(1)
  })
  it('valida assinatura e rejeita replay antigo e assinatura adulterada', () => {
    const now = Date.now(), ts = Math.floor(now/1000)
    const h = createHmac('sha256','segredo-ficticio').update(`id:789;request-id:req;ts:${ts};`).digest('hex')
    expect(assinaturaCheckoutTeste(`ts=${ts},v1=${h}`,'req','789',now)).toBe(true)
    expect(assinaturaCheckoutTeste(`ts=${ts},v1=${h}`,'req','790',now)).toBe(false)
    expect(assinaturaCheckoutTeste(`ts=${ts},v1=${h}`,'req','789',now+700000)).toBe(false)
  })
  it.each([{collector_id:999},{payer:{id:999}},{transaction_amount:11},{currency_id:'USD'},{external_reference:'outra'}])('não confirma pagamento incompatível %j', alteracao => {
    expect(pagamentoTesteConfere({...payment,...alteracao},c,'789')).toBe(false)
  })
  it('aceita pagamento entre contas fictícias marcado como real pelo provedor', () => {
    expect(pagamentoTesteConfere({...payment,live_mode:true},c,'789')).toBe(true)
  })
  it('pede reconexão se o vínculo ainda usa credencial de test_token', async () => {
    vi.mocked(decifrarCredencial).mockReturnValueOnce('TEST-antigo')
    await expect(criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).rejects.toThrow('Reconecte')
    expect(fake).not.toHaveBeenCalled()
    expect(db.marketplaceCheckoutTeste.create).not.toHaveBeenCalled()
  })
  it('recusado pelo provedor: não aprova e devolve o motivo sem texto livre', async () => {
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue(c)
    const recusado = (detalhe: string) => fake.mockImplementation(async (url: string) =>
      resposta(url.endsWith('/users/me') ? conta : {...payment,status:'rejected',status_detail:detalhe}))
    recusado('cc_rejected_other_reason')
    expect(await reconciliarCheckoutTeste('789')).toBe('nao_aprovado:rejected:cc_rejected_other_reason')
    recusado('Texto livre 123')
    expect(await reconciliarCheckoutTeste('789')).toBe('nao_aprovado:rejected:desconhecido')
    expect(db.marketplaceCheckoutTeste.updateMany).not.toHaveBeenCalled()
  })
  it('aprovação e reentrega do webhook não mexem no financeiro real', async () => {
    fake.mockImplementation(async (url: string) => resposta(url.endsWith('/users/me') ? conta : payment))
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue(c)
    expect(await reconciliarCheckoutTeste('789')).toBe('aprovado')
    db.marketplaceCheckoutTeste.updateMany.mockResolvedValue({count:0})
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue({...c,pagamentoMpId:'789'})
    expect(await reconciliarCheckoutTeste('789')).toBe('duplicado')
    expect(db.marketplaceCheckoutTeste.updateMany).toHaveBeenCalledWith({where:{projetoId:p.id,status:'ABERTO',pagamentoMpId:null},data:{status:'APROVADO',pagamentoMpId:'789',checkoutUrl:null}})
    expect(db.pagamento.update).not.toHaveBeenCalled()
    expect(db.ledgerEntry.upsert).not.toHaveBeenCalled()
  })
})
