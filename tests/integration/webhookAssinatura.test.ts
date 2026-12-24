import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})
vi.mock('../../src/services/mercadoPagoService.js', () => ({
  mpPreApproval: { get: vi.fn() },
  validateMpWebhookSignature: vi.fn(),
}))
vi.mock('../../src/services/notificacaoService.js', () => ({
  notificacaoService: { dispatch: vi.fn() },
}))

import prisma from '../../src/database/client.js'
import { mpPreApproval, validateMpWebhookSignature } from '../../src/services/mercadoPagoService.js'
import { webhookAssinaturaHandler } from '../../src/controllers/assinaturaController.js'

let app: FastifyInstance
const db = prisma as any
const assinatura = {
  id: 'assinatura-1',
  usuarioId: 'designer-1',
  planoId: 'plano-1',
  status: 'PENDENTE',
  plano: { nome: 'Profissional', precoMensal: 4900 },
}

beforeAll(async () => {
  app = Fastify()
  app.post('/assinaturas/webhook', webhookAssinaturaHandler)
  await app.ready()
})
afterAll(async () => app.close())

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(validateMpWebhookSignature).mockReturnValue(true)
  db.webhookLog.create.mockResolvedValue({})
  db.webhookLog.update.mockResolvedValue({})
  db.assinatura.findUnique.mockResolvedValue(null)
  db.assinatura.updateMany.mockResolvedValue({ count: 1 })
})

function evento(type = 'subscription_preapproval', id = '123456', requestId = 'req-1') {
  return app.inject({
    method: 'POST',
    url: '/assinaturas/webhook',
    headers: { 'x-signature': 'ts=1,v1=test', 'x-request-id': requestId },
    payload: { type, data: { id } },
  })
}

describe('Webhook de assinatura', () => {
  it('reconhece simulação com ID inexistente sem alterar assinatura', async () => {
    vi.mocked(mpPreApproval.get).mockRejectedValueOnce({ status: 404, message: 'Not found' })
    const res = await evento()
    expect(res.statusCode).toBe(200)
    expect(db.webhookLog.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'IGNORADO' }),
    }))
    expect(db.assinatura.updateMany).not.toHaveBeenCalled()
  })

  it('não mascara 404 de assinatura conhecida', async () => {
    db.assinatura.findUnique.mockResolvedValue(assinatura)
    vi.mocked(mpPreApproval.get).mockRejectedValueOnce({ status: 404, message: 'Not found' })
    expect((await evento()).statusCode).toBe(500)
    expect(db.webhookLog.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'ERRO' }),
    }))
    expect(db.assinatura.updateMany).not.toHaveBeenCalled()
  })

  it('não mascara falha transitória do gateway', async () => {
    vi.mocked(mpPreApproval.get).mockRejectedValueOnce({ status: 503, message: 'Unavailable' })
    expect((await evento()).statusCode).toBe(500)
    expect(db.webhookLog.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'ERRO' }),
    }))
  })

  it('retenta quando a assinatura real chegou antes da gravação local', async () => {
    vi.mocked(mpPreApproval.get).mockResolvedValueOnce({ status: 'pending' } as any)
    expect((await evento()).statusCode).toBe(500)
    expect(db.webhookLog.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'ERRO' }),
    }))
  })

  it('processa uma atualização legítima de assinatura conhecida', async () => {
    db.assinatura.findUnique.mockResolvedValue(assinatura)
    vi.mocked(mpPreApproval.get).mockResolvedValueOnce({ status: 'pending' } as any)
    expect((await evento('subscription_preapproval', 'preapproval-1')).statusCode).toBe(200)
    expect(mpPreApproval.get).toHaveBeenCalledWith({ id: 'preapproval-1' })
    expect(db.assinatura.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'PENDENTE' }),
    }))
    expect(db.webhookLog.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'PROCESSADO' }),
    }))
  })

  it('não consulta preapproval para evento do catálogo de planos', async () => {
    expect((await evento('subscription_preapproval_plan')).statusCode).toBe(200)
    expect(mpPreApproval.get).not.toHaveBeenCalled()
    expect(db.webhookLog.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'IGNORADO' }),
    }))
  })

  it('não reconhece uma cobrança recorrente ainda não conciliada como processada', async () => {
    expect((await evento('subscription_authorized_payment')).statusCode).toBe(500)
    expect(mpPreApproval.get).not.toHaveBeenCalled()
    expect(db.assinatura.updateMany).not.toHaveBeenCalled()
    expect(db.webhookLog.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'ERRO' }),
    }))
  })

  it('rejeita notificações sem assinatura válida antes de tocar no banco', async () => {
    vi.mocked(validateMpWebhookSignature).mockReturnValue(false)
    expect((await evento()).statusCode).toBe(401)
    expect(db.webhookLog.create).not.toHaveBeenCalled()
    expect(mpPreApproval.get).not.toHaveBeenCalled()
  })

  it('rejeita notificação sem ID de requisição antes da deduplicação', async () => {
    expect((await evento('subscription_preapproval', '123456', '')).statusCode).toBe(401)
    expect(db.webhookLog.create).not.toHaveBeenCalled()
  })
})
