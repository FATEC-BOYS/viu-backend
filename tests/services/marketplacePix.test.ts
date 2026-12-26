import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'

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
import {
  aplicarPagamentoMarketplace, assinaturaPixMarketplaceValida, criarPixMarketplace,
  estornarPixMarketplace, pagamentoMarketplaceConfere, pixMarketplaceAtivo, reconciliarPixMarketplace,
} from '../../src/services/marketplacePixService.js'
import { marketplacePixRoutes } from '../../src/routes/marketplacePix.js'

const db = prisma as any
const original = { ...env }
const id = '11111111-1111-4111-8111-111111111111'
const fatura = {
  id: 'fatura1', clienteId: 'cliente1', designerId: 'designer1', recebimentoDireto: true,
  valor: 10000, taxaPlataforma: 1000, status: 'PENDENTE',
  cliente: { nome: 'Cliente Teste', email: 'cliente@example.com' },
}
const vinculo = { usuarioId: 'designer1', mpUserId: '123', modoTeste: false,
  expiraEm: new Date(Date.now() + 86400000), accessTokenCifrado: 'cifrado' }
const tentativa = { id, faturaId: fatura.id, vendedorMpId: '123', valor: 10000, taxaPlataforma: 1000,
  chaveEstorno: '22222222-2222-4222-8222-222222222222', status: 'CRIANDO', mpPaymentId: null,
  qrCode: null, qrCodeText: null, expiraEm: new Date(Date.now() + 3600000), fatura }
const payment = { id: 789, live_mode: true, payment_method_id: 'pix', collector_id: 123,
  currency_id: 'BRL', transaction_amount: 100, application_fee: 10, external_reference: 'viu:marketplace:pix:' + id,
  status: 'approved', transaction_amount_refunded: 0 }
const resposta = (v: unknown) => new Response(JSON.stringify(v))
const fetchMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
  Object.assign(env, {
    NODE_ENV: 'production', COBRANCA_ATIVA: true, MP_MARKETPLACE_PIX_ATIVO: true,
    MP_MARKETPLACE_OAUTH_ATIVO: true, MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: true,
    MP_MARKETPLACE_MODO_TESTE: false, MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: false,
    MP_MARKETPLACE_PIX_WEBHOOK_SECRET: 'segredo-ficticio', API_PUBLIC_URL: 'https://api.example.com',
  })
  db.$queryRaw.mockResolvedValue([{ ativo: true, tipo: 'DESIGNER' }])
  db.fatura.findUnique.mockReset().mockResolvedValue(fatura)
  db.mercadoPagoVinculo.findUnique.mockReset().mockResolvedValue(vinculo)
  db.marketplacePix.findUnique.mockReset().mockResolvedValue({ ...tentativa })
  db.marketplacePix.create.mockReset().mockImplementation(async ({ data }: any) => ({ ...tentativa, ...data }))
  db.marketplacePix.update.mockReset().mockResolvedValue({})
  db.marketplacePix.updateMany.mockReset().mockResolvedValue({ count: 1 })
  db.fatura.update.mockReset().mockResolvedValue({})
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { Object.assign(env, original); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('Pix marketplace', () => {
  it('nunca cria cobrança com flags ou ambiente desligados', async () => {
    env.MP_MARKETPLACE_PIX_ATIVO = false
    expect(pixMarketplaceAtivo()).toBe(false)
    await expect(criarPixMarketplace(fatura.id, 'cliente1', '12345678909')).rejects.toThrow()
    env.MP_MARKETPLACE_PIX_ATIVO = true
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'staging')
    expect(pixMarketplaceAtivo()).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('recusa terceiro e vendedor de teste antes de chamar o provedor', async () => {
    await expect(criarPixMarketplace(fatura.id, 'outro', '12345678909')).rejects.toThrow()
    db.mercadoPagoVinculo.findUnique.mockResolvedValue({ ...vinculo, modoTeste: true })
    await expect(criarPixMarketplace(fatura.id, 'cliente1', '12345678909')).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('envia o valor e a taxa congelados usando o token do vendedor', async () => {
    let criada: any
    db.marketplacePix.create.mockImplementation(async ({ data }: any) => {
      criada = { ...tentativa, ...data }
      return criada
    })
    db.marketplacePix.findUnique.mockImplementation(async ({ where }: any) => where.faturaId ? null : criada)
    fetchMock.mockResolvedValueOnce(resposta({ id: 123, site_id: 'MLB', tags: [] }))
      .mockImplementationOnce(async (_url: string, opts: any) => resposta({ ...payment, status: 'pending',
        external_reference: JSON.parse(opts.body).external_reference,
        point_of_interaction: { transaction_data: { qr_code: 'copia-cola', qr_code_base64: 'cXJjb2Rl' } } }))
    const r = await criarPixMarketplace(fatura.id, 'cliente1', '12345678909')
    expect(r.qrCodeText).toBe('copia-cola')
    const [url, opts] = fetchMock.mock.calls[1]!
    expect(url).toBe('https://api.mercadopago.com/v1/payments')
    expect(opts.headers.Authorization).toBe('Bearer token-ficticio')
    expect(opts.headers['X-Idempotency-Key']).toBeTruthy()
    expect(JSON.parse(opts.body)).toMatchObject({ transaction_amount: 100, application_fee: 10,
      payment_method_id: 'pix', notification_url: 'https://api.example.com/marketplace/mercado-pago/pix/webhook' })
    expect(db.marketplacePix.create.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[1])
    expect(db.ledgerEntry.create).not.toHaveBeenCalled()
  })
  it('reutiliza o QR reservado e não cria outra cobrança', async () => {
    db.marketplacePix.findUnique.mockResolvedValue({ ...tentativa, status: 'PENDENTE', qrCode: 'base64', qrCodeText: 'pix' })
    fetchMock.mockResolvedValueOnce(resposta({ id: 123, site_id: 'MLB', tags: [] }))
    expect(await criarPixMarketplace(fatura.id, 'cliente1', '12345678909')).toMatchObject({ qrCodeText: 'pix' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(db.marketplacePix.create).not.toHaveBeenCalled()
  })
  it('preserva tentativa incerta após falha e não envia segundo pagamento', async () => {
    db.marketplacePix.findUnique.mockResolvedValueOnce(null)
    fetchMock.mockResolvedValueOnce(resposta({ id: 123, site_id: 'MLB', tags: [] })).mockRejectedValueOnce(new Error('timeout'))
    await expect(criarPixMarketplace(fatura.id, 'cliente1', '12345678909')).rejects.toThrow('conciliação')
    expect(db.marketplacePix.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'INCERTO' } }))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it.each([{ live_mode: false }, { collector_id: 999 }, { currency_id: 'USD' },
    { transaction_amount: 99 }, { application_fee: 1 }, { payment_method_id: 'visa' }, { external_reference: 'outro' }])(
    'recusa resposta incompatível %j', alteracao => {
      expect(pagamentoMarketplaceConfere({ ...payment, ...alteracao }, tentativa)).toBe(false)
    })
  it('exige confirmação da comissão na aprovação e aceita fee_details do provedor', () => {
    expect(pagamentoMarketplaceConfere({ ...payment, application_fee: undefined }, tentativa)).toBe(false)
    expect(pagamentoMarketplaceConfere({ ...payment, application_fee: undefined,
      fee_details: [{ type: 'application_fee', amount: 10 }] }, tentativa)).toBe(true)
    expect(pagamentoMarketplaceConfere({ ...payment,
      fee_details: [{ type: 'application_fee', amount: 9 }] }, tentativa)).toBe(false)
    expect(pagamentoMarketplaceConfere({ ...payment, status: 'pending', application_fee: undefined }, tentativa)).toBe(true)
  })
  it('envia para revisão a aprovação sem comissão confirmada', async () => {
    expect(await aplicarPagamentoMarketplace({ ...payment, application_fee: undefined })).toBe('revisar')
    expect(db.marketplacePix.update).toHaveBeenCalledWith({ where: { id }, data: { status: 'REVISAR', mpPaymentId: '789' } })
    expect(db.fatura.update).not.toHaveBeenCalled()
  })
  it('confirma uma vez sem criar saldo sacável e não regride com evento atrasado', async () => {
    expect(await aplicarPagamentoMarketplace(payment)).toBe('aprovado')
    expect(db.fatura.update).toHaveBeenCalledWith({ where: { id: fatura.id }, data: { status: 'PAGA', dataPagamento: expect.any(Date) } })
    expect(db.ledgerEntry.create).not.toHaveBeenCalled()
    db.marketplacePix.findUnique.mockResolvedValue({ ...tentativa, status: 'APROVADO', mpPaymentId: '789' })
    db.fatura.findUnique.mockResolvedValue({ ...fatura, status: 'PAGA' })
    expect(await aplicarPagamentoMarketplace({ ...payment, status: 'pending' })).toBe('duplicado')
    expect(db.fatura.update).toHaveBeenCalledTimes(1)
  })
  it('estorna pelo vendedor e só confirma após o reembolso integral', async () => {
    db.marketplacePix.findUnique.mockResolvedValue({ ...tentativa, status: 'APROVADO', mpPaymentId: '789' })
    db.fatura.findUnique.mockResolvedValue({ ...fatura, status: 'PAGA' })
    fetchMock.mockResolvedValueOnce(resposta(payment)).mockResolvedValueOnce(resposta({ id: 'refund' }))
      .mockResolvedValueOnce(resposta({ ...payment, status: 'refunded', transaction_amount_refunded: 100 }))
    expect(await estornarPixMarketplace(fatura.id)).toBe(true)
    expect(fetchMock.mock.calls[1]![1].headers['X-Idempotency-Key']).toBe(tentativa.chaveEstorno)
    expect(db.fatura.update).toHaveBeenCalledWith({ where: { id: fatura.id }, data: { status: 'ESTORNADA' } })
    expect(db.ledgerEntry.create).not.toHaveBeenCalled()
  })
  it('não marca estorno quando o provedor ainda mostra pagamento aprovado', async () => {
    db.marketplacePix.findUnique.mockResolvedValue({ ...tentativa, status: 'APROVADO', mpPaymentId: '789' })
    fetchMock.mockResolvedValueOnce(resposta(payment)).mockResolvedValueOnce(resposta({ id: 'refund' })).mockResolvedValueOnce(resposta(payment))
    await expect(estornarPixMarketplace(fatura.id)).rejects.toThrow('processamento')
    expect(db.fatura.update).not.toHaveBeenCalled()
  })
  it('não estorna um pagamento cuja identidade diverge no provedor', async () => {
    db.marketplacePix.findUnique.mockResolvedValue({ ...tentativa, status: 'APROVADO', mpPaymentId: '789' })
    fetchMock.mockResolvedValueOnce(resposta({ ...payment, collector_id: 999 }))
    await expect(estornarPixMarketplace(fatura.id)).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![1].method).toBe('GET')
  })
  it('solicita nova entrega se um pagamento conhecido perdeu o vínculo', async () => {
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(null)
    db.marketplacePix.findUnique.mockResolvedValue({ ...tentativa, mpPaymentId: '789' })
    await expect(reconciliarPixMarketplace('789', '123')).rejects.toThrow('conciliação')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('valida assinatura e rejeita replay ou webhook adulterado', async () => {
    const ts = Math.floor(Date.now() / 1000)
    const hash = createHmac('sha256', 'segredo-ficticio').update(`id:789;request-id:req;ts:${ts};`).digest('hex')
    const sig = `ts=${ts},v1=${hash}`
    expect(assinaturaPixMarketplaceValida(sig, 'req', '789')).toBe(true)
    expect(assinaturaPixMarketplaceValida(sig, 'req', '790')).toBe(false)
    expect(assinaturaPixMarketplaceValida(sig, 'req', '789', Date.now() + 700000)).toBe(false)
    const app = Fastify()
    await app.register(marketplacePixRoutes)
    const r = await app.inject({ method: 'POST', url: '/marketplace/mercado-pago/pix/webhook?data.id=789',
      headers: { 'x-signature': sig, 'x-request-id': 'req' }, payload: { type: 'payment', data: { id: 790 }, user_id: 123, live_mode: true } })
    expect(r.statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
    await app.close()
  })
  it('consulta o pagamento autenticado e confirma o webhook uma única vez', async () => {
    const ts = Math.floor(Date.now() / 1000)
    const hash = createHmac('sha256', 'segredo-ficticio').update(`id:789;request-id:req;ts:${ts};`).digest('hex')
    const app = Fastify()
    await app.register(marketplacePixRoutes)
    const op = { method: 'POST' as const, url: '/marketplace/mercado-pago/pix/webhook?data.id=789',
      headers: { 'x-signature': `ts=${ts},v1=${hash}`, 'x-request-id': 'req' },
      payload: { type: 'payment', data: { id: 789 }, user_id: 123, live_mode: true } }
    fetchMock.mockImplementation(async () => resposta(payment))
    expect((await app.inject(op)).statusCode).toBe(200)
    expect(fetchMock).toHaveBeenCalledWith('https://api.mercadopago.com/v1/payments/789',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token-ficticio' }) }))
    expect(db.fatura.update).toHaveBeenCalledTimes(1)
    db.marketplacePix.findUnique.mockResolvedValue({ ...tentativa, status: 'APROVADO', mpPaymentId: '789' })
    db.fatura.findUnique.mockResolvedValue({ ...fatura, status: 'PAGA' })
    expect((await app.inject(op)).statusCode).toBe(200)
    expect(db.fatura.update).toHaveBeenCalledTimes(1)
    await app.close()
  })
  it('pede reentrega quando a consulta autenticada falha', async () => {
    const ts = Math.floor(Date.now() / 1000)
    const hash = createHmac('sha256', 'segredo-ficticio').update(`id:789;request-id:req;ts:${ts};`).digest('hex')
    fetchMock.mockRejectedValue(new Error('falha-ficticia'))
    const app = Fastify()
    await app.register(marketplacePixRoutes)
    const r = await app.inject({ method: 'POST', url: '/marketplace/mercado-pago/pix/webhook?data.id=789',
      headers: { 'x-signature': `ts=${ts},v1=${hash}`, 'x-request-id': 'req' },
      payload: { type: 'payment', data: { id: 789 }, user_id: 123, live_mode: true } })
    expect(r.statusCode).toBe(503)
    expect(db.fatura.update).not.toHaveBeenCalled()
    await app.close()
  })
})
