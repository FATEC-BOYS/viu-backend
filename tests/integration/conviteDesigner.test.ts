import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const db = criarPrismaMock()
  return { default: db, prisma: db }
})

import prisma from '../../src/database/client.js'
import { buildServer } from '../../src/index.js'
import { CLIENTE, DESIGNER, makeToken, ORIGIN, type TestUser } from '../helpers/token.js'

const db = prisma as any
let app: FastifyInstance
beforeAll(async () => { app = await buildServer(); await app.ready() })
afterAll(async () => { await app.close() })
beforeEach(() => {
  vi.clearAllMocks()
  db.conviteDesigner.findFirst.mockResolvedValue({ id: 'cv1', clienteId: CLIENTE.id, cliente: { nome: 'Júlia Souza' } })
  db.conviteDesigner.updateMany.mockResolvedValue({ count: 1 })
})

async function chamar(quem: TestUser | null, method: 'GET' | 'POST', url: string) {
  if (quem) db.sessao.findFirst.mockResolvedValue({ id: 's', usuario: { ...quem, ativo: true } })
  return app.inject({
    method, url, ...(method === 'POST' && { payload: {} }),
    headers: { ...ORIGIN, ...(quem && { authorization: `Bearer ${await makeToken(quem)}` }) },
  })
}

it('o cliente gera um link, e o banco nunca vê o token', async () => {
  const res = await chamar(CLIENTE, 'POST', '/convites-designer')
  expect(res.statusCode).toBe(201)
  const { token } = res.json().data
  const gravado = db.conviteDesigner.create.mock.calls[0][0].data
  expect(gravado.clienteId).toBe(CLIENTE.id)
  expect(JSON.stringify(gravado)).not.toContain(token)
})

it('designer não gera, e cliente não aceita', async () => {
  expect((await chamar(DESIGNER, 'POST', '/convites-designer')).statusCode).toBe(403)
  expect((await chamar(CLIENTE, 'POST', '/convites-designer/abc/aceitar')).statusCode).toBe(403)
  expect(db.vinculoCliente.upsert).not.toHaveBeenCalled()
})

it('a página pública só mostra o primeiro nome', async () => {
  expect((await chamar(null, 'GET', '/convites-designer/abc')).json().data).toEqual({ cliente: 'Júlia' })
})

it('aceitar põe o cliente na carteira e avisa quem chamou', async () => {
  const res = await chamar(DESIGNER, 'POST', '/convites-designer/abc/aceitar')
  expect(res.statusCode).toBe(200)
  expect(db.vinculoCliente.upsert.mock.calls[0][0].create).toEqual({ designerId: DESIGNER.id, clienteId: CLIENTE.id })
  expect(db.notificacao.create.mock.calls[0][0].data).toMatchObject({ usuarioId: CLIENTE.id, tipo: 'CONVITE_DESIGNER_ACEITO' })
})

it('vencido, usado ou inventado: 404, sem entregar contato', async () => {
  db.conviteDesigner.findFirst.mockResolvedValue(null)
  expect((await chamar(null, 'GET', '/convites-designer/abc')).statusCode).toBe(404)
  const res = await chamar(DESIGNER, 'POST', '/convites-designer/abc/aceitar')
  expect(res.statusCode).toBe(404)
  expect(res.json().codigo).toBe('CONVITE_INVALIDO')
  const { where } = db.conviteDesigner.findFirst.mock.calls[0][0]
  expect(where).toMatchObject({ usadoEm: null, expiraEm: { gt: expect.any(Date) }, cliente: { ativo: true } })
})

it('dois aceites juntos: só um leva', async () => {
  db.conviteDesigner.updateMany.mockResolvedValue({ count: 0 })
  expect((await chamar(DESIGNER, 'POST', '/convites-designer/abc/aceitar')).statusCode).toBe(404)
  expect(db.vinculoCliente.upsert).not.toHaveBeenCalled()
})
