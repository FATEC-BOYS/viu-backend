/**
 * Regressões da auditoria de login/segurança (2026-12-13).
 *
 * Contexto: front em viu.sansadigital.com.br (Vercel) e API em
 * *.up.railway.app — cross-site. Em produção, GET sem Origin respondia 500
 * (CORS rejeitando webhook/health check) e o preflight não incluía PATCH.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const mock = criarPrismaMock()
  return { default: mock, prisma: mock }
})

vi.mock('../../src/services/notificacaoService.js', async () => {
  const { criarNotificacaoMock } = await import('../helpers/notificacaoMock.js')
  return criarNotificacaoMock()
})

import prisma from '../../src/database/client.js'
import { buildServer } from '../../src/index.js'
import { makeToken, DESIGNER, ADMIN, ORIGIN } from '../helpers/token.js'
import { emitirDesafio2FA } from '../../src/services/usuarioService.js'
import { hashTokenDeSessao } from '../../src/utils/tokenHash.js'

const db = prisma as any
let app: FastifyInstance

beforeAll(async () => {
  app = await buildServer()
  await app.ready()
})

afterAll(async () => {
  await app.close()
})

beforeEach(() => {
  vi.clearAllMocks()
  db.sessao.findFirst.mockResolvedValue({ id: 'csessao000000000000000001' })
})

describe('CORS', () => {
  it('requisição sem Origin (webhook/health check) não é rejeitada', async () => {
    const res = await app.inject({ method: 'GET', url: '/' })
    expect(res.statusCode).toBe(200)
  })

  it('preflight PATCH de origem permitida inclui PATCH nos métodos', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/equipes/cequipe000000000000000001/membros/cusuario0000000000000001',
      headers: {
        ...ORIGIN,
        'access-control-request-method': 'PATCH',
        'access-control-request-headers': 'content-type',
      },
    })
    expect(res.statusCode).toBe(204)
    expect(res.headers['access-control-allow-methods']).toContain('PATCH')
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000')
    expect(res.headers['access-control-allow-credentials']).toBe('true')
  })

  it('origem de navegador não permitida não recebe ACAO nem vira 500', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/',
      headers: { origin: 'https://site-hostil.example' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('escrita por cookie com Origin estranho segue recusada (CSRF)', async () => {
    const token = await makeToken(DESIGNER)
    const res = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { origin: 'https://site-hostil.example' },
      cookies: { viu_token: token },
    })
    expect(res.statusCode).toBe(403)
  })
})

describe('login', () => {
  it('e-mail com caixa diferente da do cadastro entra (conta antiga mista)', async () => {
    const senhaHash = await bcrypt.hash('SenhaForte1!', 10)
    db.usuario.findUnique.mockResolvedValue(null)
    db.usuario.findFirst.mockResolvedValue({
      id: DESIGNER.id,
      email: 'Designer@Test.com',
      senha: senhaHash,
      nome: DESIGNER.nome,
      tipo: 'DESIGNER',
      avatar: null,
      ativo: true,
      twoFactorEnabled: false,
      emailVerificado: true,
    })
    db.sessao.create.mockResolvedValue({})

    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...ORIGIN },
      payload: { email: '  designer@test.com ', senha: 'SenhaForte1!' },
    })

    expect(res.statusCode).toBe(200)
    // Sessão gravada só com hash — nunca o token cru.
    const dados = db.sessao.create.mock.calls[0][0].data
    expect(dados.token).toBeUndefined()
    expect(dados.refreshToken).toBeUndefined()
    expect(dados.tokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(dados.refreshTokenHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('conta sem senha (criada pelo designer) recebe 401 com caminho, não 500', async () => {
    db.usuario.findUnique.mockResolvedValue({
      id: 'ccliente00000000000000001',
      email: 'cliente@test.com',
      senha: null,
      nome: 'Cliente',
      tipo: 'CLIENTE',
      avatar: null,
      ativo: true,
      twoFactorEnabled: false,
      emailVerificado: false,
    })

    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...ORIGIN },
      payload: { email: 'cliente@test.com', senha: 'qualquer' },
    })

    expect(res.statusCode).toBe(401)
    expect(res.json().codigo).toBe('CONTA_SEM_SENHA')
    expect(res.json().message).toContain('esqueci minha senha')
  })

  it('senha errada e e-mail inexistente têm a mesma resposta', async () => {
    db.usuario.findUnique.mockResolvedValue(null)
    db.usuario.findFirst.mockResolvedValue(null)
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...ORIGIN },
      payload: { email: 'ninguem@test.com', senha: 'qualquer' },
    })
    expect(res.statusCode).toBe(401)
    expect(res.json().message).toBe('E-mail ou senha incorretos. Confira e tente de novo.')
  })
})

describe('2FA no login', () => {
  it('sem desafio assinado, userId + código não entram', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/2fa/login',
      headers: { ...ORIGIN },
      payload: { userId: DESIGNER.id, code: '123456' },
    })
    expect(res.statusCode).toBe(400)
    expect(db.sessao.create).not.toHaveBeenCalled()
  })

  it('desafio de outro usuário não conclui o login', async () => {
    const desafio = await emitirDesafio2FA('coutro0000000000000000001')
    const res = await app.inject({
      method: 'POST',
      url: '/auth/2fa/login',
      headers: { ...ORIGIN },
      payload: { desafio2FA: desafio, userId: DESIGNER.id, code: '123456' },
    })
    expect(res.statusCode).toBe(400)
    expect(db.sessao.create).not.toHaveBeenCalled()
  })
})

describe('logout', () => {
  it('corpo JSON vazio não recusa o logout e o refresh revoga a sessão', async () => {
    db.sessao.updateMany.mockResolvedValue({ count: 1 })
    const res = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { ...ORIGIN, 'content-type': 'application/json' },
      cookies: { viu_refresh_token: 'refresh-vivo' },
      payload: '',
    })
    expect(res.statusCode).toBe(200)
    const where = db.sessao.updateMany.mock.calls[0][0].where
    expect(where.OR).toContainEqual({
      refreshTokenHash: hashTokenDeSessao('refresh-vivo'),
    })
  })
})

describe('authenticate relê o usuário do banco', () => {
  it('ADMIN rebaixado no banco perde o papel mesmo com JWT antigo', async () => {
    const token = await makeToken(ADMIN)
    db.sessao.findFirst.mockResolvedValue({
      id: 'csessao000000000000000001',
      usuarioId: ADMIN.id,
      impersonadoPorId: null,
      usuario: { id: ADMIN.id, email: ADMIN.email, nome: ADMIN.nome, tipo: 'DESIGNER', ativo: true },
    })
    const res = await app.inject({
      method: 'GET',
      url: '/usuarios',
      headers: { authorization: `Bearer ${token}`, ...ORIGIN },
    })
    expect(res.statusCode).toBe(403)
  })

  it('conta desativada no banco não autentica com JWT válido', async () => {
    const token = await makeToken(DESIGNER)
    db.sessao.findFirst.mockResolvedValue({
      id: 'csessao000000000000000001',
      usuarioId: DESIGNER.id,
      impersonadoPorId: null,
      usuario: { id: DESIGNER.id, email: DESIGNER.email, nome: DESIGNER.nome, tipo: 'DESIGNER', ativo: false },
    })
    const res = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${token}`, ...ORIGIN },
    })
    expect(res.statusCode).toBe(401)
  })
})
