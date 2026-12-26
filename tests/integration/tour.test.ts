import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const db = criarPrismaMock()
  return { default: db, prisma: db }
})

import prisma from '../../src/database/client.js'
import { buildServer } from '../../src/index.js'
import { CLIENTE, makeToken, ORIGIN } from '../helpers/token.js'

const db = prisma as any
let app: FastifyInstance
beforeAll(async () => { app = await buildServer(); await app.ready() })
afterAll(async () => { await app.close() })
beforeEach(() => {
  vi.clearAllMocks()
  db.usuario.updateMany.mockResolvedValue({ count: 1 })
})

const dispensar = async (sessao: object | null) => {
  db.sessao.findFirst.mockResolvedValue(sessao)
  return app.inject({
    method: 'POST', url: '/usuarios/eu/tour', payload: { id: 'outra-conta' },
    headers: { ...ORIGIN, ...(sessao && { authorization: `Bearer ${await makeToken(CLIENTE)}` }) },
  })
}

it('marca só a conta da sessão, e só na primeira vez', async () => {
  const res = await dispensar({ id: 's', usuario: { ...CLIENTE, ativo: true } })
  expect(res.statusCode).toBe(200)
  expect(db.usuario.updateMany).toHaveBeenCalledWith({
    where: { id: CLIENTE.id, tourDispensadoEm: null },
    data: { tourDispensadoEm: expect.any(Date) },
  })
})

it('exige sessão', async () => {
  expect((await dispensar(null)).statusCode).toBe(401)
  expect(db.usuario.updateMany).not.toHaveBeenCalled()
})

it('admin dentro da conta não gasta a estreia da pessoa', async () => {
  const res = await dispensar({ id: 's', impersonadoPorId: 'admin', usuario: { ...CLIENTE, ativo: true } })
  expect(res.statusCode).toBe(403)
  expect(db.usuario.updateMany).not.toHaveBeenCalled()
})
