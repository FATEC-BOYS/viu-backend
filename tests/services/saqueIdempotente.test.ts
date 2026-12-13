/**
 * Saque idempotente: duplo clique não cria dois saques nem lança o débito
 * duas vezes no ledger.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})

import prisma from '../../src/database/client.js'
import { SaqueService } from '../../src/services/saqueService.js'

const db = prisma as any
const service = new SaqueService()

beforeEach(() => vi.clearAllMocks())

describe('solicitarSaque com chave de idempotência', () => {
  it('retry com a mesma chave devolve o saque existente', async () => {
    db.saque.findUnique.mockResolvedValue({
      id: 'csaque0000000000000000001',
      designerId: 'd1',
      valor: 10000,
      status: 'SOLICITADO',
      criadoEm: new Date(),
      chavePix: { id: 'cpix1' },
    })

    const saque = await service.solicitarSaque('d1', 'cpix1', 10000, 'chave-clique-1')

    expect(saque.id).toBe('csaque0000000000000000001')
    expect(db.saque.create).not.toHaveBeenCalled()
  })

  it('chave de outro designer não devolve o saque alheio', async () => {
    db.saque.findUnique.mockResolvedValue({
      id: 'csaque0000000000000000001',
      designerId: 'outro',
      valor: 10000,
      status: 'SOLICITADO',
      criadoEm: new Date(),
      chavePix: { id: 'cpix1' },
    })

    await expect(
      service.solicitarSaque('d1', 'cpix1', 10000, 'chave-clique-1'),
    ).rejects.toThrow('Acesso negado')
  })
})

describe('processarSaque', () => {
  it('concluir de novo é sucesso idempotente, sem segundo lançamento', async () => {
    db.saque.findUnique.mockResolvedValue({
      id: 's1', designerId: 'd1', valor: 10000, status: 'CONCLUIDO',
    })

    const saque = await service.processarSaque('s1', 'CONCLUIDO')

    expect(saque.status).toBe('CONCLUIDO')
    expect(db.ledgerEntry.upsert).not.toHaveBeenCalled()
    expect(db.saque.updateMany).not.toHaveBeenCalled()
  })

  it('conclusão usa CAS e ledger por upsert na referência única', async () => {
    db.saque.findUnique
      .mockResolvedValueOnce({ id: 's1', designerId: 'd1', valor: 10000, status: 'PROCESSANDO' })
      .mockResolvedValue({ id: 's1', designerId: 'd1', valor: 10000, status: 'CONCLUIDO' })
    db.saque.updateMany.mockResolvedValue({ count: 1 })

    await service.processarSaque('s1', 'CONCLUIDO')

    expect(db.saque.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', status: 'PROCESSANDO' },
      data: { status: 'CONCLUIDO' },
    })
    expect(db.ledgerEntry.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { referencia: 'saque:s1' },
        create: expect.objectContaining({ tipo: 'DEBITO', valor: 10000 }),
      }),
    )
  })
})
