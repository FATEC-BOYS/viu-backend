import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const mock = criarPrismaMock()
  return { default: mock, prisma: mock }
})

import prisma from '../../src/database/client.js'
import { buildServer } from '../../src/index.js'
import { CLIENTE, ORIGIN } from '../helpers/token.js'

const db = prisma as any
const URL_BASE = '/links/tok-publico/acesso'

/** O cliente abre o link, recebe o código no e-mail e entra — sem senha. */
describe('entrada do cliente por código', () => {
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
    db.linkCompartilhado.findUnique.mockResolvedValue({
      id: 'clink1', tipo: 'ARTE', arteId: 'carte1', revogado: false, expiraEm: null,
      limiteTentativas: null, acessos: 1, somenteLeitura: true,
      arte: {
        nome: 'Capa',
        projeto: { cliente: { ...CLIENTE, ativo: true, excluidoEm: null, twoFactorEnabled: false } },
      },
    })
    db.codigoAcesso.create.mockResolvedValue({ id: 'ccod1' })
    db.codigoAcesso.updateMany.mockResolvedValue({ count: 1 })
    db.usuario.findUnique.mockResolvedValue({ ...CLIENTE, avatar: null, ativo: true, emailVerificado: true })
  })

  it('pede, digita com espaço no meio, e sai com a sessão em cookie HttpOnly', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const pedido = await app.inject({ method: 'POST', url: `${URL_BASE}/codigo`, headers: ORIGIN, payload: {} })
    expect(pedido.statusCode).toBe(200)
    expect(pedido.body).not.toContain(CLIENTE.email)

    const codigo = String(log.mock.calls.map((c) => c[0]).find((l) => String(l).startsWith('[CÓDIGO'))).match(/(\d{6})$/)![1]
    log.mockRestore()
    const { codigoHash } = db.codigoAcesso.create.mock.calls[0][0].data
    db.codigoAcesso.findFirst.mockResolvedValue({ id: 'ccod1', codigoHash })

    const res = await app.inject({
      method: 'POST', url: `${URL_BASE}/entrar`, headers: ORIGIN,
      payload: { codigo: `${codigo.slice(0, 3)} ${codigo.slice(3)}` },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.usuario.id).toBe(CLIENTE.id)
    expect(res.json().data.token).toBeUndefined()
    expect(res.cookies.find((c: any) => c.name === 'viu_token')).toMatchObject({ httpOnly: true })
  })

  it('código errado responde 400, nunca 401 — não há sessão para expirar', async () => {
    db.codigoAcesso.findFirst.mockResolvedValue({ id: 'ccod1', codigoHash: 'f'.repeat(64) })
    const res = await app.inject({ method: 'POST', url: `${URL_BASE}/entrar`, headers: ORIGIN, payload: { codigo: '123456' } })
    expect(res.statusCode).toBe(400)
    expect(res.json().codigo).toBe('CODIGO_INVALIDO')
    expect(res.cookies).toHaveLength(0)
  })

  it('código incompleto é barrado antes de gastar uma tentativa', async () => {
    const res = await app.inject({ method: 'POST', url: `${URL_BASE}/entrar`, headers: ORIGIN, payload: { codigo: '123' } })
    expect(res.statusCode).toBe(400)
    expect(db.codigoAcesso.updateMany).not.toHaveBeenCalled()
  })

  it('recusa origem de outro site', async () => {
    const res = await app.inject({
      method: 'POST', url: `${URL_BASE}/entrar`, headers: { origin: 'https://golpe.example' }, payload: { codigo: '123456' },
    })
    expect(res.statusCode).toBe(403)
  })
})
