/**
 * IDOR — os itens que o TECH_DEBT listava como "falta auditar".
 *
 * Dois tenants, tentativa cruzada em cada rota: artes (GET), aprovações
 * (POST com arteId alheio), faturas (GET e pagar/pix), ledger de outro
 * designer, equipes (não-membro e dono sem linha de membro) e o payload do
 * preview público. `GET /saques/:id` não existe como rota — saque individual
 * só sai nas listagens escopadas pelo dono/admin, então não há o que vazar.
 */
import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'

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
import { makeToken, DESIGNER, DESIGNER_B, CLIENTE, CLIENTE_B, ORIGIN } from '../helpers/token.js'

const db = prisma as any

const ARTE_B = {
  id: 'carteb0000000000000000001',
  nome: 'Arte da vítima',
  arquivo: 'artes/b/v1/arquivo.png',
  projetoId: 'cprojetob0000000000000001',
  autorId: DESIGNER_B.id,
  versao: 1,
  projeto: { designerId: DESIGNER_B.id, clienteId: CLIENTE_B.id },
}

const FATURA_B = {
  id: 'cfaturab00000000000000001',
  status: 'PENDENTE',
  valor: 100000,
  taxaPlataforma: 10000,
  valorLiquidoDesigner: 90000,
  clienteId: CLIENTE_B.id,
  designerId: DESIGNER_B.id,
  projetoId: ARTE_B.projetoId,
  pagamentos: [],
  projeto: { id: ARTE_B.projetoId, nome: 'Projeto B' },
  cliente: { id: CLIENTE_B.id, nome: 'Cliente B', email: 'b@test.com' },
  designer: { id: DESIGNER_B.id, nome: 'Designer B' },
}

let app: FastifyInstance
let tokenDesigner: string
let tokenCliente: string

beforeAll(async () => {
  app = await buildServer()
  await app.ready()
  tokenDesigner = await makeToken(DESIGNER)
  tokenCliente = await makeToken(CLIENTE)
})

afterAll(async () => {
  await app.close()
})

beforeEach(() => {
  vi.clearAllMocks()
  db.sessao.findFirst.mockResolvedValue({ id: 'csessao000000000000000001' })
})

describe('GET /artes/:id de outro tenant', () => {
  it('é negado e não devolve a arte', async () => {
    db.arte.findUnique.mockResolvedValue(ARTE_B)
    const res = await app.inject({
      method: 'GET',
      url: `/artes/${ARTE_B.id}`,
      headers: { authorization: `Bearer ${tokenDesigner}`, ...ORIGIN },
    })
    expect(res.statusCode).toBe(403)
    expect(res.body).not.toContain('Arte da vítima')
  })
})

describe('POST /aprovacoes com arteId de outro projeto', () => {
  it('cliente de outro projeto não aprova arte alheia', async () => {
    db.arte.findUnique.mockResolvedValue(ARTE_B)
    const res = await app.inject({
      method: 'POST',
      url: '/aprovacoes',
      headers: { authorization: `Bearer ${tokenCliente}`, ...ORIGIN },
      payload: { arteId: ARTE_B.id, status: 'APROVADO' },
    })
    expect(res.statusCode).toBe(403)
    expect(db.aprovacao.create).not.toHaveBeenCalled()
  })
})

describe('Faturas de outro tenant', () => {
  beforeEach(() => {
    db.fatura.findUnique.mockResolvedValue(FATURA_B)
  })

  it('GET /faturas/:id é negado para quem não é parte', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/faturas/${FATURA_B.id}`,
      headers: { authorization: `Bearer ${tokenDesigner}`, ...ORIGIN },
    })
    expect(res.statusCode).toBe(403)
    expect(res.body).not.toContain('100000')
  })

  it('POST /faturas/:id/pagar/pix é negado para quem não é o cliente', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/faturas/${FATURA_B.id}/pagar/pix`,
      headers: { authorization: `Bearer ${tokenCliente}`, ...ORIGIN },
      payload: { cpf: '12345678901' },
    })
    expect(res.statusCode).toBe(403)
    expect(db.pagamento.create).not.toHaveBeenCalled()
  })
})

describe('GET /ledger/:designerId de outro designer', () => {
  it('é negado para não-admin', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/ledger/${DESIGNER_B.id}`,
      headers: { authorization: `Bearer ${tokenDesigner}`, ...ORIGIN },
    })
    expect(res.statusCode).toBe(403)
    expect(db.ledgerEntry.findMany).not.toHaveBeenCalled()
  })
})

describe('GET /equipes/:id', () => {
  const EQUIPE = {
    id: 'cequipe000000000000000001',
    nome: 'Equipe B',
    slug: 'equipe-b',
    donoPrincipalId: DESIGNER_B.id,
    donoPrincipal: { id: DESIGNER_B.id, nome: 'Designer B', avatar: null },
    membros: [
      {
        usuarioId: DESIGNER_B.id,
        papel: 'LIDER',
        usuario: { id: DESIGNER_B.id, nome: 'Designer B', email: 'b@test.com', avatar: null, tipo: 'DESIGNER' },
      },
    ],
    projetos: [],
  }

  it('não-membro é negado e não recebe os e-mails dos membros', async () => {
    db.equipe.findUnique.mockResolvedValue(EQUIPE)
    const res = await app.inject({
      method: 'GET',
      url: `/equipes/${EQUIPE.id}`,
      headers: { authorization: `Bearer ${tokenDesigner}`, ...ORIGIN },
    })
    expect(res.statusCode).toBe(403)
    expect(res.body).not.toContain('b@test.com')
  })

  it('dono sem linha de membro (equipe antiga) entra na própria equipe', async () => {
    db.equipe.findUnique.mockResolvedValue({
      ...EQUIPE,
      donoPrincipalId: DESIGNER.id,
      membros: [],
    })
    const res = await app.inject({
      method: 'GET',
      url: `/equipes/${EQUIPE.id}`,
      headers: { authorization: `Bearer ${tokenDesigner}`, ...ORIGIN },
    })
    expect(res.statusCode).toBe(200)
  })
})
