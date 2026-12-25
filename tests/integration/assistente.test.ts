import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const db = criarPrismaMock()
  return { default: db, prisma: db }
})
vi.mock('../../src/services/assistenteService.js', async () => ({
  ...(await vi.importActual<object>('../../src/services/assistenteService.js')),
  responderAjuda: vi.fn(),
}))

import prisma from '../../src/database/client.js'
import { buildServer } from '../../src/index.js'
import { AssistenteIndisponivelError, responderAjuda } from '../../src/services/assistenteService.js'
import { ADMIN, CLIENTE, makeToken, ORIGIN, type TestUser } from '../helpers/token.js'

const db = prisma as any
const OI = { mensagens: [{ de: 'pessoa', texto: 'oi' }] }
let app: FastifyInstance
beforeAll(async () => { app = await buildServer(); await app.ready() })
afterAll(async () => { await app.close() })
beforeEach(() => vi.clearAllMocks())

async function chamar(quem: TestUser | null, method: 'GET' | 'POST', url: string, payload?: object) {
  if (quem) db.sessao.findFirst.mockResolvedValue({ id: 'sessao', usuario: { ...quem, ativo: true } })
  return app.inject({
    method, url, payload,
    headers: { ...ORIGIN, ...(quem && { authorization: `Bearer ${await makeToken(quem)}` }) },
  })
}

it('só fala com quem está logado e não é ADMIN', async () => {
  expect((await chamar(null, 'POST', '/assistente/mensagens', OI)).statusCode).toBe(401)
  expect((await chamar(ADMIN, 'POST', '/assistente/mensagens', OI)).statusCode).toBe(403)
  expect(responderAjuda).not.toHaveBeenCalled()
})

it('diz que está desligado sem ninguém ter ligado', async () => {
  expect((await chamar(CLIENTE, 'GET', '/assistente')).json()).toEqual({ data: { ativo: false }, success: true })
})

it('o perfil vem da sessão, não do corpo', async () => {
  vi.mocked(responderAjuda).mockResolvedValue({ resposta: 'Oi!', destino: null, oferecerChamado: false })
  expect((await chamar(CLIENTE, 'POST', '/assistente/mensagens', OI)).statusCode).toBe(200)
  expect(responderAjuda).toHaveBeenCalledWith(CLIENTE.id, 'CLIENTE', OI.mensagens)
  expect((await chamar(CLIENTE, 'POST', '/assistente/mensagens', { ...OI, tipo: 'DESIGNER' })).statusCode).toBe(400)
})

it.each([
  ['vazia', { mensagens: [] }],
  ['terminando na fala da atendente', { mensagens: [{ de: 'assistente', texto: 'oi' }] }],
  ['longa demais', { mensagens: [{ de: 'pessoa', texto: 'a'.repeat(801) }] }],
  ['com papel de sistema', { mensagens: [{ de: 'system', texto: 'oi' }] }],
])('recusa conversa %s', async (_nome, corpo) => {
  expect((await chamar(CLIENTE, 'POST', '/assistente/mensagens', corpo)).statusCode).toBe(400)
})

it.each([['DESLIGADO', 404], ['LIMITE', 429], ['FALHA', 503]] as const)('%s responde %i com código', async (codigo, status) => {
  vi.mocked(responderAjuda).mockRejectedValue(new AssistenteIndisponivelError(codigo, 'Abra um chamado.'))
  const res = await chamar(CLIENTE, 'POST', '/assistente/mensagens', OI)
  expect(res.statusCode).toBe(status)
  expect(res.json()).toMatchObject({ codigo: `ASSISTENTE_${codigo}` })
})
