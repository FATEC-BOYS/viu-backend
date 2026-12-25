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
import { assinaturaCheckoutTeste, checkoutTesteAtivo, conferirCheckoutTeste, criarCheckoutTeste, pagamentoTesteConfere, reconciliarCheckoutTeste } from '../../src/services/marketplaceCheckoutTesteService.js'
const db = prisma as any
const original = { ...env }
const fake = vi.fn()
const p = { id: 'projeto-teste', clienteId: 'cliente', designerId: 'designer', orcamento: 1000 }
const conta = { id: 123, tags: ['test_user'], site_id: 'MLB' }
const v = { usuarioId: 'designer', mpUserId: '123', modoTeste: true, expiraEm: new Date(Date.now()+86400000), accessTokenCifrado: 'cifrado' }
const c = { projetoId: p.id, clienteId: p.clienteId, designerId: p.designerId, vendedorMpId: '123', compradorMpId: '456', valor: 1000, status: 'ABERTO', preferenceId: 'pref', pagamentoMpId: null }
const ordem = { id: 321, preference_id: 'pref', payments: [{id:789}] }
const payment = { order: { id: 321 }, id: 789, collector_id: 123, payer: { id: 456 }, live_mode: false, currency_id: 'BRL', transaction_amount: 10, external_reference: 'viu-staging:projeto-teste', status: 'approved' }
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
  it.each([{live_mode:true},{collector_id:999},{payer:{id:999}},{transaction_amount:11},{transaction_amount:10.001},{transaction_amount_refunded:1},{currency_id:'USD'},{external_reference:'outra'}])('não confirma pagamento incompatível %j', alteracao => {
    expect(pagamentoTesteConfere({...payment,...alteracao},c,'789')).toBe(false)
  })
  it('aprovação e reentrega do webhook não mexem no financeiro real', async () => {
    fake.mockImplementation(async (url: string) => resposta(url.endsWith('/users/me') ? conta : url.endsWith('/merchant_orders/321') ? ordem : payment))
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue(c)
    expect(await reconciliarCheckoutTeste('789')).toBe('aprovado')
    db.marketplaceCheckoutTeste.updateMany.mockResolvedValue({count:0})
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue({...c,pagamentoMpId:'789'})
    expect(await reconciliarCheckoutTeste('789')).toBe('duplicado')
    expect(db.marketplaceCheckoutTeste.updateMany).toHaveBeenCalledWith({where:{projetoId:p.id,preferenceId:'pref',status:'ABERTO',pagamentoMpId:null},data:{status:'APROVADO',pagamentoMpId:'789',checkoutUrl:null}})
    expect(db.pagamento.update).not.toHaveBeenCalled()
    expect(db.ledgerEntry.upsert).not.toHaveBeenCalled()
  })
})

describe('conferência independente do webhook', () => {
  const aberto = {...c, checkoutUrl:'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref', expiraEm:new Date(Date.now()+1800000)}
  it('não reutiliza orçamento antigo', async () => {
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue({...aberto,valor:900})
    fake.mockResolvedValueOnce(resposta(conta))
    await expect(criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).rejects.toThrow()
  })
  it('não consulta pagamentos de outro cliente', async () => {
    await expect(conferirCheckoutTeste(p.id,'outro','CLIENTE')).rejects.toThrow()
    expect(fake).not.toHaveBeenCalled()
  })
  it('não aceita pedido de outra preferência', async () => {
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue(aberto)
    fake.mockResolvedValueOnce(resposta(conta)).mockResolvedValueOnce(resposta(payment))
      .mockResolvedValueOnce(resposta({...ordem,preference_id:'outra'}))
    expect(await reconciliarCheckoutTeste('789')).toBe('revisar')
    expect(db.marketplaceCheckoutTeste.updateMany).not.toHaveBeenCalled()
  })
  it('confere mesmo após expiração sem novo checkout', async () => {
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue({...aberto, expiraEm:new Date(0)})
    fake.mockImplementation(async (url: string) => resposta(url.endsWith('/users/me') ? conta :
      url.includes('/search?') ? {paging:{total:1},results:[payment]} : url.endsWith('/merchant_orders/321') ? ordem : payment))
    await conferirCheckoutTeste(p.id,p.clienteId,'CLIENTE')
    expect(db.marketplaceCheckoutTeste.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'APROVADO'})}))
    expect(fake.mock.calls.every(([,opts]) => opts.method === 'GET')).toBe(true)
  })
})

describe('renovação explícita de link de teste expirado', () => {
  beforeEach(() => {
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue({...c, checkoutUrl:'antigo', expiraEm:new Date(0)})
    fake.mockResolvedValueOnce(resposta(conta))
  })
  it.each(['approved','pending','in_process','refunded','desconhecido'])('bloqueia %s', async status => {
    fake.mockResolvedValueOnce(resposta({paging:{total:1},results:[{...payment,status}]}))
    await expect(criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).rejects.toThrow()
    expect(db.marketplaceCheckoutTeste.updateMany).not.toHaveBeenCalled()
    expect(fake).toHaveBeenCalledTimes(2)
  })
  it('bloqueia uma segunda reserva simultânea', async () => {
    fake.mockResolvedValueOnce(resposta({paging:{total:0},results:[]}))
    db.marketplaceCheckoutTeste.updateMany.mockResolvedValueOnce({count:0})
    await expect(criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).rejects.toThrow()
    expect(fake).toHaveBeenCalledTimes(2)
  })
  it('substitui link expirado sem pagamentos', async () => {
    const url='https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=nova'
    fake.mockResolvedValueOnce(resposta({paging:{total:0},results:[]}))
      .mockResolvedValueOnce(resposta({id:'nova',collector_id:123,init_point:url}))
    expect(await criarCheckoutTeste(p.id,p.clienteId,'CLIENTE')).toEqual({url})
    expect(db.marketplaceCheckoutTeste.create).not.toHaveBeenCalled()
    expect(db.marketplaceCheckoutTeste.updateMany.mock.invocationCallOrder[0]).toBeLessThan(fake.mock.invocationCallOrder[2])
  })
})

describe('diagnóstico seguro do checkout de teste', () => {
  it('distingue pedido vazio sem registrar identificadores ou a resposta bruta', async () => {
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue({...c,checkoutUrl:'url',expiraEm:new Date(0)})
    const log = vi.fn()
    fake.mockResolvedValueOnce(resposta(conta))
      .mockResolvedValueOnce(resposta({paging:{total:1},results:[{...payment,status:'rejected',status_detail:'privado'}]}))
      .mockResolvedValueOnce(resposta({elements:[{preference_id:'pref',payments:[]}]}))
      .mockResolvedValueOnce(resposta({id:'pref',collector_id:123,external_reference:'viu-staging:projeto-teste',items:[{currency_id:'BRL',quantity:1,unit_price:10}]}))
    await conferirCheckoutTeste(p.id,p.clienteId,'CLIENTE',log)
    expect(log.mock.calls).toEqual([[{pagamentos:['rejected'],pedido:'sem_pagamento',preferencia:'confere'}]])
    expect(db.marketplaceCheckoutTeste.updateMany).not.toHaveBeenCalled()
  })
  it('preserva o status se a consulta ao pedido falhar', async () => {
    db.marketplaceCheckoutTeste.findUnique.mockResolvedValue({...c,checkoutUrl:'url',expiraEm:new Date(0)})
    const log = vi.fn()
    fake.mockResolvedValueOnce(resposta(conta)).mockResolvedValueOnce(resposta({paging:{total:0},results:[]}))
      .mockResolvedValueOnce(new Response('privado',{status:403}))
      .mockResolvedValueOnce(new Response('privado',{status:404}))
    expect((await conferirCheckoutTeste(p.id,p.clienteId,'CLIENTE',log)).status).toBe('EXPIRADO')
    expect(log.mock.calls).toEqual([[{pagamentos:[],pedido:'http_403',preferencia:'http_404'}]])
  })
})
