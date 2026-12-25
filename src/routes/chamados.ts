import type { FastifyInstance } from 'fastify'
import {
  abrirChamado,
  listarChamadosDoSuporte,
  listarMeusChamados,
  mudarStatusDoChamado,
  obterChamado,
  responderChamado,
} from '../controllers/chamadoController.js'
import { authenticate } from '../middleware/authMiddleware.js'
import { requireRole } from '../middleware/authorizationMiddleware.js'
import { validateBody, validateCuidParam, validateQuery } from '../middleware/validationMiddleware.js'
import {
  AbrirChamadoRequestSchema,
  ListarChamadosQuerySchema,
  MensagemChamadoRequestSchema,
  StatusChamadoRequestSchema,
} from '../schemas/validation.js'
import { chaveDoComentario } from '../utils/rateLimitComentario.js'

export async function chamadosRoutes(fastify: FastifyInstance) {
  // Limite por credencial, não por IP: cada chamado avisa os admins e manda
  // e-mail, e um escritório inteiro divide o mesmo IP.
  fastify.post('/chamados', {
    config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: chaveDoComentario } },
    preHandler: [authenticate, validateBody(AbrirChamadoRequestSchema)],
  }, abrirChamado)

  fastify.get('/chamados', {
    preHandler: [authenticate, validateQuery(ListarChamadosQuerySchema)],
  }, listarMeusChamados)

  // O dono ou um ADMIN; a regra mora no serviço, junto da consulta.
  fastify.get('/chamados/:id', { preHandler: [authenticate, validateCuidParam] }, obterChamado)
  fastify.post('/chamados/:id/mensagens', {
    config: { rateLimit: { max: 20, timeWindow: '10 minutes', keyGenerator: chaveDoComentario } },
    preHandler: [authenticate, validateCuidParam, validateBody(MensagemChamadoRequestSchema)],
  }, responderChamado)

  fastify.get('/admin/chamados', {
    preHandler: [authenticate, requireRole('ADMIN'), validateQuery(ListarChamadosQuerySchema)],
  }, listarChamadosDoSuporte)
  fastify.patch('/admin/chamados/:id/status', {
    preHandler: [authenticate, requireRole('ADMIN'), validateCuidParam, validateBody(StatusChamadoRequestSchema)],
  }, mudarStatusDoChamado)
}
