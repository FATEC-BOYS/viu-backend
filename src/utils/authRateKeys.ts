import { createHmac } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import { env } from '../config/env.js'

/** Store only pseudonymous identifiers, never raw credentials or email addresses. */
export function chavePrivada(escopo: string, valor: string): string {
  return createHmac('sha256', env.JWT_SECRET).update(escopo).update('\0').update(valor).digest('hex')
}

export function chavePorIp(request: FastifyRequest): string {
  return chavePrivada('ip', request.ip)
}

export function chaveDeLogin(request: FastifyRequest): string {
  const email = (request.body as { email?: unknown } | undefined)?.email
  return chavePrivada('login', request.ip + '\0' + (typeof email === 'string' ? email.trim().toLowerCase() : ''))
}
