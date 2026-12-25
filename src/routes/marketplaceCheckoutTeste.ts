import type { FastifyInstance, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/authMiddleware.js'
import { env } from '../config/env.js'
import { assinaturaCheckoutTeste, checkoutTesteAtivo, conferirCheckoutTeste, criarCheckoutTeste, reconciliarCheckoutTeste, statusCheckoutTeste } from '../services/marketplaceCheckoutTesteService.js'
import { RecusaDeRegra } from '../utils/recusaDeRegra.js'

type R = FastifyRequest & { usuario?: { id: string; tipo: string; impersonadoPor?: string | null } }

export async function marketplaceCheckoutTesteRoutes(app: FastifyInstance) {
  const base = '/marketplace/mercado-pago/checkout-teste'
  const opts = { preHandler: authenticate, config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }
  app.get(base + '/:projetoId', opts, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const u = (req as R).usuario
    if (!u || u.impersonadoPor) return reply.code(403).send({ success: false })
    try {
      return { success: true, data: await statusCheckoutTeste((req.params as { projetoId: string }).projetoId, u.id, u.tipo) }
    } catch {
      return reply.code(403).send({ success: false, message: 'Checkout de teste indisponível.' })
    }
  })
  app.post(base + '/:projetoId', opts, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const u = (req as R).usuario
    if (!u || u.impersonadoPor || u.tipo !== 'CLIENTE') return reply.code(403).send({ success: false })
    try {
      return { success: true, data: await criarCheckoutTeste((req.params as { projetoId: string }).projetoId, u.id, u.tipo) }
    } catch (erro) {
      if (erro instanceof RecusaDeRegra) return reply.code(409).send({ success: false, message: erro.message })
      req.log.warn('Checkout marketplace de teste não concluído')
      return reply.code(503).send({ success: false, message: 'Checkout de teste indisponível.' })
    }
  })
  app.post(base + '/:projetoId/conferir', { preHandler: authenticate, config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const u = (req as R).usuario
    if (!u || u.impersonadoPor || !checkoutTesteAtivo()) return reply.code(403).send({ success: false })
    try {
      const data = await conferirCheckoutTeste((req.params as { projetoId: string }).projetoId, u.id, u.tipo,
        resumo => req.log.info(resumo, 'Diagnóstico de checkout fictício'))
      req.log.info({ status: data.status }, 'Conferência do checkout de teste')
      return { success: true, data }
    } catch (erro) {
      if (erro instanceof RecusaDeRegra) return reply.code(409).send({ success: false })
      req.log.warn('Consulta ao Mercado Pago de teste indisponível')
      return reply.code(503).send({ success: false })
    }
  })
  app.post(base + '/webhook', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!checkoutTesteAtivo()) return reply.code(404).send({ success: false })
    const query = req.query as Record<string, unknown>
    const body = req.body as { type?: string; data?: { id?: unknown }; user_id?: unknown } | undefined
    const id = typeof query['data.id'] === 'string' ? query['data.id'] : ''
    const sig = req.headers['x-signature'], requestId = req.headers['x-request-id']
    if (typeof sig !== 'string' || typeof requestId !== 'string' || !assinaturaCheckoutTeste(sig, requestId, id) ||
      String(body?.data?.id) !== id) return reply.code(401).send({ success: false })
    if (body?.type !== 'payment' || String(body.user_id) !== env.MP_MARKETPLACE_TEST_SELLER_ID) return { success: true }
    try {
      const resultado = await reconciliarCheckoutTeste(id)
      req.log.info({ resultado }, 'Webhook checkout marketplace de teste')
      return { success: true }
    } catch {
      req.log.warn('Webhook checkout marketplace de teste não concluído')
      return reply.code(503).send({ success: false })
    }
  })
}
