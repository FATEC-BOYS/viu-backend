/**
 * Quem não participa de projeto nenhum não encontra nada na busca, contra
 * Postgres de verdade.
 *
 * O filtro é SQL escrito à mão (`id = ANY('{}'::text[])`), e o mock do Prisma
 * não executa SQL: só o banco prova que a lista vazia devolve zero linhas.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { buscaService } from '../../src/services/buscaService.js'
import { getAccessibleProjectIds } from '../../src/utils/projectAccess.js'

const prisma = new PrismaClient()

const DESIGNER = 'cdb-busca-escopo-designer'
const CLIENTE = 'cdb-busca-escopo-cliente'
const NOVATA = 'cdb-busca-escopo-novata'
const PROJETO = 'cdb-busca-escopo-projeto'
const ARTE = 'cdb-busca-escopo-arte'
const TERMO = 'zebrafone'

async function limpar() {
  await prisma.arte.deleteMany({ where: { id: ARTE } })
  await prisma.projeto.deleteMany({ where: { id: PROJETO } })
  await prisma.usuario.deleteMany({ where: { id: { in: [DESIGNER, CLIENTE, NOVATA] } } })
}

beforeAll(async () => {
  await limpar()
  await prisma.usuario.createMany({
    data: [
      { id: DESIGNER, email: 'designer.escopo@teste.com', nome: 'Designer', tipo: 'DESIGNER' },
      { id: CLIENTE, email: 'cliente.escopo@teste.com', nome: 'Cliente', tipo: 'CLIENTE' },
      { id: NOVATA, email: 'novata.escopo@teste.com', nome: 'Novata', tipo: 'CLIENTE' },
    ],
  })
  await prisma.projeto.create({
    data: { id: PROJETO, nome: `Marca ${TERMO}`, designerId: DESIGNER, clienteId: CLIENTE },
  })
  await prisma.arte.create({
    data: {
      id: ARTE,
      nome: `Logo ${TERMO}`,
      arquivo: 'artes/teste.png',
      tipo: 'image/png',
      tamanho: 1n,
      projetoId: PROJETO,
      autorId: DESIGNER,
    },
  })
})

afterAll(async () => {
  await limpar()
  await prisma.$disconnect()
})

async function buscarComo(usuarioId: string) {
  const projetoIds = await getAccessibleProjectIds(usuarioId)
  return buscaService.buscarTudo(TERMO, { projetoIds: projetoIds ?? undefined })
}

describe('escopo da busca no banco', () => {
  it('conta sem projeto não vê projeto, arte nem total dos outros', async () => {
    expect(await buscarComo(NOVATA)).toEqual({ projetos: [], artes: [], total: 0 })
  })

  it('quem participa do projeto continua encontrando', async () => {
    for (const pessoa of [DESIGNER, CLIENTE]) {
      const achados = await buscarComo(pessoa)
      expect(achados.projetos.map((p) => p.id)).toEqual([PROJETO])
      expect(achados.artes.map((a) => a.id)).toEqual([ARTE])
      expect(achados.total).toBe(2)
    }
  })
})
