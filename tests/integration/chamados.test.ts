/** As rotas de chamado: quem entra, o que é recusado e com qual resposta. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const db = criarPrismaMock()
  return { default: db, prisma: db }
})

import prisma from '../../src/database/client.js'
import { buildServer } from '../../src/index.js'
import { ADMIN, CLIENTE, DESIGNER, makeToken, ORIGIN, type TestUser } from '../helpers/token.js'

const db = prisma as any
const ID = 'c' + 'a'.repeat(24)
const VALIDO = { assunto: 'Link não abre', mensagem: 'O link da arte não abre.', tela: '/links' }
let app: FastifyInstance

beforeAll(async () => { app = await buildServer(); await app.ready() })
afterAll(async () => { await app.close() })
beforeEach(() => vi.clearAllMocks())

async function chamar(quem: TestUser | null, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  if (quem) db.sessao.findFirst.mockResolvedValue({ id: 'sessao', usuario: { ...quem, ativo: true } })
  return app.inject({
    method, url, payload,
    headers: { ...ORIGIN, ...(quem && { authorization: `Bearer ${await makeToken(quem)}` }) },
  })
}

it('exige sessão para pedir ajuda', async () => {
  expect((await chamar(null, 'POST', '/chamados', VALIDO)).statusCode).toBe(401)
  expect(db.chamado.create).not.toHaveBeenCalled()
})

it('cliente abre chamado, e o dono é a sessão, não o corpo', async () => {
  db.chamado.create.mockResolvedValue({ id: ID, ...VALIDO, status: 'ABERTO', usuario: CLIENTE, criadoEm: new Date() })
  const res = await chamar(CLIENTE, 'POST', '/chamados', VALIDO)
  expect(res.statusCode).toBe(201)
  expect(db.chamado.create.mock.calls[0][0].data.usuarioId).toBe(CLIENTE.id)

  const forjado = await chamar(CLIENTE, 'POST', '/chamados', { ...VALIDO, usuarioId: DESIGNER.id })
  expect(forjado.statusCode).toBe(400)
})

it.each([
  ['mensagem só com espaços', { ...VALIDO, mensagem: '      ' }],
  ['mensagem longa demais', { ...VALIDO, mensagem: 'a'.repeat(4001) }],
  ['tela com query, que pode levar token', { ...VALIDO, tela: '/convites?token=segredo' }],
  ['tela que é endereço externo', { ...VALIDO, tela: 'https://outro.com' }],
])('recusa %s', async (_nome, corpo) => {
  expect((await chamar(CLIENTE, 'POST', '/chamados', corpo)).statusCode).toBe(400)
  expect(db.chamado.create).not.toHaveBeenCalled()
})

describe('área do suporte', () => {
  it.each([DESIGNER, CLIENTE])('é negada para $tipo', async (quem) => {
    expect((await chamar(quem, 'GET', '/admin/chamados')).statusCode).toBe(403)
    expect((await chamar(quem, 'PATCH', `/admin/chamados/${ID}/status`, { status: 'RESOLVIDO' })).statusCode).toBe(403)
    expect(db.chamado.findMany).not.toHaveBeenCalled()
  })

  it('devolve a fila para o admin', async () => {
    const res = await chamar(ADMIN, 'GET', '/admin/chamados?status=ABERTO')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ data: [], porStatus: { ABERTO: 0 }, pagination: { page: 1, limit: 20 } })
  })

  it('recusa status que não existe', async () => {
    expect((await chamar(ADMIN, 'GET', '/admin/chamados?status=FECHADO')).statusCode).toBe(400)
  })
})

it('chamado de outra pessoa responde 404', async () => {
  db.chamado.findUnique.mockResolvedValue({ id: ID, usuarioId: 'outra', mensagens: [], usuario: {} })
  expect((await chamar(DESIGNER, 'GET', `/chamados/${ID}`)).statusCode).toBe(404)
  expect((await chamar(DESIGNER, 'POST', `/chamados/${ID}/mensagens`, { mensagem: 'oi' })).statusCode).toBe(404)
})
