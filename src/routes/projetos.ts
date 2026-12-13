// src/routes/projetos.ts
/**
 * Definições das rotas de projetos
 *
 * Esta camada apenas registra as rotas e associa cada uma aos seus
 * respectivos controladores e middlewares. Manter a definição das
 * rotas separada simplifica a visualização do que está disponível na
 * API e facilita a composição de middlewares.
 */

import { FastifyInstance } from 'fastify'
import {
  listProjetos,
  getProjetoById,
  createProjeto,
  createPrimeiraEntrega,
  updateProjeto,
  deleteProjeto,
  dashboardStats,
  listProjetosByDesigner,
} from '../controllers/projetoController.js'
import {
  validateCreateProjeto,
  validatePrimeiraEntrega,
  validateUpdateProjeto,
} from '../middleware/projetoMiddleware.js'
import { authenticate } from '../middleware/authMiddleware.js'
import { requireOwnership, requireRole, requireDesignerDoProjeto } from '../middleware/authorizationMiddleware.js'
import { validatePagination, validateCuidParam } from '../middleware/validationMiddleware.js'
import { requirePlanLimit } from '../middleware/planLimitMiddleware.js'
import { requireEmailVerificado } from '../middleware/emailVerificadoMiddleware.js'
import { limitarCriacaoDeCliente } from '../middleware/registroLimiteMiddleware.js'

export async function projetosRoutes(fastify: FastifyInstance) {
  // Listagem com filtros e paginação (requer autenticação e validação)
  fastify.get('/projetos', { preHandler: [authenticate, validatePagination] }, listProjetos)
  // Detalhamento de projeto (requer autenticação, validação de ID e acesso ao projeto)
  fastify.get('/projetos/:id', { preHandler: [authenticate, validateCuidParam, requireOwnership('projeto')] }, getProjetoById)
  // Criação de projeto com validação (requer autenticação)
  fastify.post(
    '/projetos',
    {
      preHandler: [authenticate, requireEmailVerificado, requirePlanLimit('projetos'), validateCreateProjeto],
    },
    createProjeto,
  )
  /*
   * Primeira entrega (onboarding): cliente + projeto numa transação só.
   * As guardas são as dos dois endpoints que ela substitui somadas —
   * e-mail verificado e teto de projetos de `POST /projetos`, e o balde de
   * criação de clientes de `POST /clientes`, que é o que limita quantos
   * e-mails alguém pode testar para descobrir quem tem conta no VIU.
   */
  fastify.post(
    '/projetos/primeira-entrega',
    {
      preHandler: [
        authenticate,
        requireEmailVerificado,
        requirePlanLimit('projetos'),
        limitarCriacaoDeCliente,
        validatePrimeiraEntrega,
      ],
    },
    createPrimeiraEntrega,
  )
  // Atualização de projeto com validação (requer autenticação, validação de ID e ownership)
  fastify.put(
    '/projetos/:id',
    {
      preHandler: [authenticate, validateCuidParam, requireDesignerDoProjeto(), validateUpdateProjeto],
    },
    updateProjeto,
  )
  // Remoção de projeto (requer autenticação, validação de ID e ownership)
  fastify.delete('/projetos/:id', { preHandler: [authenticate, validateCuidParam, requireDesignerDoProjeto()] }, deleteProjeto)
  // Dashboard de estatísticas (requer autenticação e papel de ADMIN)
  fastify.get('/projetos/stats/dashboard', { preHandler: [authenticate, requireRole('ADMIN')] }, dashboardStats)
  // Listagem por designer (requer autenticação e validação de ID)
  fastify.get('/designers/:designerId/projetos', { preHandler: [authenticate, validateCuidParam] }, listProjetosByDesigner)
}