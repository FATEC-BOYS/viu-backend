import type { FastifyInstance, FastifyReply } from 'fastify'
import { authenticate } from '../middleware/authMiddleware.js'
import { requireRole } from '../middleware/authorizationMiddleware.js'
import {
  aceitarConviteDesigner,
  ConviteDesignerInvalidoError,
  criarConviteDesigner,
  lerConviteDesigner,
} from '../services/conviteDesignerService.js'
import { chaveDoComentario } from '../utils/rateLimitComentario.js'

interface ComToken { Params: { token: string } }

function responderInvalido(erro: unknown, reply: FastifyReply) {
  if (!(erro instanceof ConviteDesignerInvalidoError)) throw erro
  return reply.status(404).send({ message: erro.message, codigo: 'CONVITE_INVALIDO', success: false })
}

export async function convitesDesignerRoutes(fastify: FastifyInstance) {
  fastify.post('/convites-designer', {
    config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: chaveDoComentario } },
    preHandler: [authenticate, requireRole('CLIENTE')],
  }, async (request, reply) => {
    const data = await criarConviteDesigner((request as any).usuario.id)
    return reply.status(201).send({ data, success: true })
  })

  // Pública: quem recebe o convite ainda não tem conta.
  fastify.get<ComToken>('/convites-designer/:token', {
    config: { rateLimit: { max: 30, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    try {
      return { data: await lerConviteDesigner(request.params.token), success: true }
    } catch (erro) {
      return responderInvalido(erro, reply)
    }
  })

  fastify.post<ComToken>('/convites-designer/:token/aceitar', {
    preHandler: [authenticate, requireRole('DESIGNER')],
  }, async (request, reply) => {
    try {
      const { id, nome } = (request as any).usuario
      return { data: await aceitarConviteDesigner(request.params.token, { id, nome }), success: true }
    } catch (erro) {
      return responderInvalido(erro, reply)
    }
  })
}
