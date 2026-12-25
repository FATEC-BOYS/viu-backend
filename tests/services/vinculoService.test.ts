import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const db = criarPrismaMock()
  return { default: db, prisma: db }
})

import prisma from '../../src/database/client.js'
import { vinculoService } from '../../src/services/vinculoService.js'

const db = prisma as any
beforeEach(() => {
  vi.clearAllMocks()
  db.projeto.findFirst.mockResolvedValue(null)
  db.vinculoCliente.findUnique.mockResolvedValue(null)
  db.vinculoCliente.upsert.mockResolvedValue({ id: 'v1' })
})

describe('romper vínculo', () => {
  it('vale para contato salvo antes do primeiro projeto', async () => {
    db.vinculoCliente.findUnique.mockResolvedValue({ id: 'v1' })
    await vinculoService.romper('d1', 'c1')
    expect(db.vinculoCliente.upsert.mock.calls[0][0].update.rompidoEm).toBeInstanceOf(Date)
  })

  it('vale para quem tem projeto em comum', async () => {
    db.projeto.findFirst.mockResolvedValue({ id: 'p1' })
    await expect(vinculoService.romper('d1', 'c1')).resolves.toBeTruthy()
  })

  it('não revela nem cria laço com quem está fora da carteira', async () => {
    await expect(vinculoService.romper('d1', 'estranho')).rejects.toThrow('Vínculo não encontrado')
    expect(db.vinculoCliente.upsert).not.toHaveBeenCalled()
  })
})
