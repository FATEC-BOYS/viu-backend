/**
 * O escopo de acesso da busca: `[]` não é o mesmo que ausência de escopo.
 *
 * `getAccessibleProjectIds` devolve `null` para ADMIN ("não filtre") e `[]`
 * para quem não participa de projeto nenhum ("não devolva nada"). A busca
 * testava `projetoIds?.length`, que trata os dois igual: a conta recém-criada
 * buscava sem filtro e recebia projetos e artes de todo mundo.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})

import prisma from '../../src/database/client.js'
import { buscaService } from '../../src/services/buscaService.js'

const consultas = () => vi.mocked(prisma.$queryRaw).mock.calls.map((c) => JSON.stringify(c))

beforeEach(() => {
  vi.clearAllMocks()
  // Listagem e contagem saem do mesmo $queryRaw; a contagem lê `count`.
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 0n }])
})

describe('escopo de acesso da busca', () => {
  it('filtra por projeto também quando a pessoa não tem projeto nenhum', async () => {
    await buscaService.buscarTudo('logo', { projetoIds: [] })

    // Lista e contagem, de projetos e de artes: as quatro precisam do filtro,
    // senão o total denuncia o que a lista esconde.
    expect(consultas()).toHaveLength(4)
    for (const consulta of consultas()) expect(consulta).toContain('ANY(')
  })

  it('filtra pelos projetos da pessoa quando ela tem', async () => {
    await buscaService.buscarTudo('logo', { projetoIds: ['projeto-da-pessoa'] })

    for (const consulta of consultas()) {
      expect(consulta).toContain('ANY(')
      expect(consulta).toContain('projeto-da-pessoa')
    }
  })

  it('não filtra quando não há escopo, que é o caso do ADMIN', async () => {
    await buscaService.buscarTudo('logo', {})

    for (const consulta of consultas()) expect(consulta).not.toContain('ANY(')
  })
})
