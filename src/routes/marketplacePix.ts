import type { FastifyInstance } from 'fastify'
import { env } from '../config/env.js'
import { assinaturaPixMarketplaceValida, reconciliarPixMarketplace } from '../services/marketplacePixService.js'

export async function marketplacePixRoutes(app: FastifyInstance) {
  app.post('/marketplace/mercado-pago/pix/webhook', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    if (process.env.RAILWAY_ENVIRONMENT_NAME !== 'production' || !env.MP_MARKETPLACE_PIX_WEBHOOK_SECRET) {
      return reply.code(404).send({ success: false })
    }
    const query = req.query as Record<string, unknown>
    const body = req.body as { type?: unknown; data?: { id?: unknown }; user_id?: unknown; live_mode?: unknown } | undefined
    const id = typeof query['data.id'] === 'string' ? query['data.id'] : ''
    const sig = req.headers['x-signature'], requestId = req.headers['x-request-id']
    if (typeof sig !== 'string' || typeof requestId !== 'string' ||
        !assinaturaPixMarketplaceValida(sig, requestId, id) || String(body?.data?.id) !== id) {
      return reply.code(401).send({ success: false })
    }
    if (body?.type !== 'payment' || body.live_mode !== true || !/^\d{1,20}$/.test(String(body.user_id ?? ''))) {
      return { success: true }
    }
    try {
      const resultado = await reconciliarPixMarketplace(id, String(body.user_id))
      req.log.info({ resultado }, 'Conciliação Pix marketplace')
      return { success: true }
    } catch {
      // O provedor pode reenviar. Não inclua payload, CPF ou token no log.
      req.log.warn('Conciliação Pix marketplace indisponível')
      return reply.code(503).send({ success: false })
    }
  })
}
