import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { authenticate } from '../middleware/authMiddleware.js'
import { env } from '../config/env.js'
import { iniciarMarketplace, concluirMarketplace, statusMarketplace, desvincularMarketplace } from '../services/mercadoPagoMarketplaceService.js'
import { pixMarketplaceAtivo } from '../services/marketplacePixService.js'
import { RecusaDeRegra } from '../utils/recusaDeRegra.js'
import { diagnosticoOAuthMarketplace } from '../utils/oauthLog.js'

type UsuarioRequest = FastifyRequest & { usuario?: { id: string; tipo: string; impersonadoPor?: string | null } }

function designerProprio(request: UsuarioRequest, reply: FastifyReply): string | null {
  const usuario = request.usuario
  if (usuario?.tipo !== 'DESIGNER' || usuario.impersonadoPor) {
    reply.status(403).send({ success: false, message: 'Somente o próprio designer pode conectar sua conta Mercado Pago.' })
    return null
  }
  return usuario.id
}

function destino(status: 'conectado' | 'cancelado' | 'erro') {
  const url = new URL('/perfil', env.FRONTEND_URL)
  url.searchParams.set('mercadoPago', status)
  return url.toString()
}

function comDisponibilidadePix<T extends { disponivel: boolean }>(status: T) {
  return { ...status, pixDisponivel: status.disponivel && pixMarketplaceAtivo() }
}

export async function mercadoPagoMarketplaceRoutes(app: FastifyInstance) {
  const base = '/marketplace/mercado-pago'
  app.get(`${base}/status`, { preHandler: authenticate }, async (request, reply) => {
    const id = designerProprio(request, reply)
    if (!id) return
    reply.header('Cache-Control', 'no-store')
    return { success: true, data: comDisponibilidadePix(await statusMarketplace(id)) }
  })

  app.post(`${base}/conectar`, {
    preHandler: authenticate,
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const id = designerProprio(request, reply)
    if (!id) return
    reply.header('Cache-Control', 'no-store')
    try {
      return { success: true, data: await iniciarMarketplace(id) }
    } catch (erro) {
      if (erro instanceof RecusaDeRegra) return reply.status(409).send({ success: false, message: erro.message })
      // Evite propagar/logar objetos que possam conter segredo ou dados OAuth.
      request.log.error('Falha ao iniciar vínculo Mercado Pago')
      return reply.status(500).send({ success: false, message: 'Não foi possível iniciar a conexão.' })
    }
  })

  app.post(`${base}/desvincular`, {
    preHandler: authenticate,
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const id = designerProprio(request, reply)
    if (!id) return
    reply.header('Cache-Control', 'no-store')
    try {
      return { success: true, data: comDisponibilidadePix(await desvincularMarketplace(id)) }
    } catch (erro) {
      if (erro instanceof RecusaDeRegra) return reply.status(409).send({ success: false, message: erro.message })
      request.log.error('Falha ao desvincular Mercado Pago')
      return reply.status(500).send({ success: false, message: 'Não foi possível desvincular a conta.' })
    }
  })

  app.get(`${base}/callback`, {
    onRequest: async (_request, reply) => {
      reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
    },
    preHandler: authenticate,
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const id = designerProprio(request, reply)
    if (!id) return
    const query = request.query as { state?: unknown; code?: unknown; error?: unknown }
    const negado = query.error === 'access_denied' && query.code === undefined
    const autorizado = typeof query.code === 'string' && query.code.length > 0 && query.error === undefined
    if (typeof query.state !== 'string' || !query.state || (!negado && !autorizado)) {
      return reply.redirect(destino('erro'), 303)
    }
    try {
      const status = await concluirMarketplace(id, query.state, negado ? null : query.code as string)
      return reply.redirect(destino(status), 303)
    } catch (erro) {
      request.log.warn(diagnosticoOAuthMarketplace(erro), 'Vínculo Mercado Pago não concluído')
      return reply.redirect(destino('erro'), 303)
    }
  })
}
