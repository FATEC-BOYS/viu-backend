import type { FastifyReply, FastifyRequest } from 'fastify'
import { env } from '../config/env.js'

/** Piloto: mantém módulos comerciais para revisão do ADM sem apagar os dados. */
/**
 * A flag viaja para o front nas respostas de sessão (`/auth/me`, login,
 * refresh, 2FA): sem ela o front decidia sozinho pelo papel e virar
 * `FINANCEIRO_APENAS_ADMIN=false` no servidor liberava a API mas não a
 * interface. Não é segredo — é o estado do piloto, e quem barra de verdade
 * continua sendo este middleware (403), não a tela.
 */
export function comFlagFinanceiro<T extends object>(usuario: T): T & { financeiroApenasAdmin: boolean } {
  return { ...usuario, financeiroApenasAdmin: env.FINANCEIRO_APENAS_ADMIN }
}

export async function financeiroApenasAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!env.FINANCEIRO_APENAS_ADMIN) return
  const usuario = (request as FastifyRequest & { usuario?: { tipo?: string } }).usuario
  if (usuario?.tipo !== 'ADMIN') {
    reply.status(403).send({ success: false, message: 'Este recurso não está disponível no piloto.' })
  }
}
