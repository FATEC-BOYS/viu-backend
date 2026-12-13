import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PagamentoService } from '../../src/services/pagamentoService.js'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})

vi.mock('../../src/services/mercadoPagoService.js', () => ({
  mpPayment: { get: vi.fn() },
  mpPreApproval: {},
  mpRefund: { total: vi.fn() },
  validateMpWebhookSignature: vi.fn().mockReturnValue(true),
}))

import prisma from '../../src/database/client.js'
import { mpPayment } from '../../src/services/mercadoPagoService.js'

const service = new PagamentoService()

beforeEach(() => vi.clearAllMocks())

// ─── handleWebhookPagamento ────────────────────────────────────────────────

describe('PagamentoService.handleWebhookPagamento', () => {
  it('atualiza pagamento para APROVADO e cria ledger CREDITO para fatura', async () => {
    vi.mocked(mpPayment.get).mockResolvedValue({ id: 999, status: 'approved', transaction_amount: 100, currency_id: 'BRL' } as any)
    vi.mocked(prisma.pagamento.findUnique).mockResolvedValue({
      id: 'pag1', mpPaymentId: '999', status: 'PENDENTE', faturaId: 'fat1', valor: 10000,
    } as any)
    vi.mocked(prisma.pagamento.update).mockResolvedValue({} as any)
    vi.mocked(prisma.fatura.findUnique).mockResolvedValue({
      status: 'PENDENTE', valorLiquidoDesigner: 8000, designerId: 'd1',
    } as any)
    vi.mocked(prisma.pagamento.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked(prisma.fatura.updateMany).mockResolvedValue({ count: 1 } as any)

    await service.handleWebhookPagamento('999')

    // CAS: a escrita carrega o status lido no where.
    expect(prisma.pagamento.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pag1', status: 'PENDENTE' },
        data: expect.objectContaining({ status: 'APROVADO' }),
      }),
    )
    expect(prisma.ledgerEntry.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { referencia: 'fatura:fat1' },
        create: expect.objectContaining({ tipo: 'CREDITO', valor: 8000 }),
      }),
    )
  })

  it('ignora transição inválida e não atualiza pagamento', async () => {
    vi.mocked(mpPayment.get).mockResolvedValue({ id: 998, status: 'pending' } as any)
    vi.mocked(prisma.pagamento.findUnique).mockResolvedValue({
      id: 'pag2', mpPaymentId: '998', status: 'APROVADO', faturaId: null,
    } as any)

    await service.handleWebhookPagamento('998')

    expect(prisma.pagamento.update).not.toHaveBeenCalled()
  })

  it('retorna sem erro quando pagamento não existe no banco', async () => {
    vi.mocked(mpPayment.get).mockResolvedValue({ id: 997, status: 'approved' } as any)
    vi.mocked(prisma.pagamento.findUnique).mockResolvedValue(null)

    await expect(service.handleWebhookPagamento('997')).resolves.toBeUndefined()
    expect(prisma.pagamento.update).not.toHaveBeenCalled()
  })

  it('retorna sem erro quando mpPayment não retorna id', async () => {
    vi.mocked(mpPayment.get).mockResolvedValue(null as any)

    await expect(service.handleWebhookPagamento('996')).resolves.toBeUndefined()
  })

  it('cria ledger DEBITO de estorno quando pagamento → ESTORNADO', async () => {
    vi.mocked(mpPayment.get).mockResolvedValue({ id: 995, status: 'refunded' } as any)
    vi.mocked(prisma.pagamento.findUnique).mockResolvedValue({
      id: 'pag3', mpPaymentId: '995', status: 'APROVADO', faturaId: 'fat2',
    } as any)
    vi.mocked(prisma.pagamento.update).mockResolvedValue({} as any)
    vi.mocked(prisma.fatura.findUnique).mockResolvedValue({
      valorLiquidoDesigner: 5000, designerId: 'd2',
    } as any)
    /*
     * A transação roda de verdade. Antes o teste trocava `$transaction` por um
     * valor pronto e checava só que ela tinha sido chamada — passava com
     * qualquer conteúdo dentro, inclusive nenhum. O nome do teste fala de um
     * lançamento DEBITO; é ele que precisa ser verificado.
     */
    vi.mocked(prisma.$transaction).mockImplementation(async (arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    )
    vi.mocked(prisma.fatura.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked(prisma.pagamento.updateMany).mockResolvedValue({ count: 1 } as any)

    await service.handleWebhookPagamento('995')

    expect(prisma.fatura.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'ESTORNADA' } }),
    )
    expect(prisma.ledgerEntry.upsert).toHaveBeenCalledWith({
      where: { referencia: 'estorno-fatura:fat2' },
      update: {},
      create: expect.objectContaining({
        tipo: 'DEBITO',
        valor: 5000,
        referencia: 'estorno-fatura:fat2',
        designerId: 'd2',
      }),
    })
  })

  it('webhook chegando depois da arbitragem não debita o designer de novo', async () => {
    // O estorno tem dois disparadores agora. Sem o compare-and-set, o segundo a
    // chegar criaria um segundo DEBITO pelo mesmo dinheiro.
    vi.mocked(mpPayment.get).mockResolvedValue({ id: 994, status: 'refunded' } as any)
    vi.mocked(prisma.pagamento.findUnique).mockResolvedValue({
      id: 'pag4', mpPaymentId: '994', status: 'APROVADO', faturaId: 'fat3',
    } as any)
    vi.mocked(prisma.pagamento.update).mockResolvedValue({} as any)
    vi.mocked(prisma.fatura.findUnique).mockResolvedValue({
      valorLiquidoDesigner: 5000, designerId: 'd2',
    } as any)
    vi.mocked(prisma.$transaction).mockImplementation(async (arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    )
    // Zero linhas afetadas: a fatura já estava ESTORNADA.
    vi.mocked(prisma.fatura.updateMany).mockResolvedValue({ count: 0 } as any)

    await service.handleWebhookPagamento('994')

    expect(prisma.ledgerEntry.upsert).not.toHaveBeenCalled()
  })
})

// ─── processarWebhookAsync ────────────────────────────────────────────────

describe('PagamentoService.processarWebhookAsync', () => {
  it('cria WebhookLog e processa pagamento', async () => {
    vi.mocked(prisma.webhookLog.create).mockResolvedValue({} as any)
    vi.mocked(prisma.webhookLog.update).mockResolvedValue({} as any)
    vi.mocked(mpPayment.get).mockResolvedValue(null as any)
    vi.mocked(prisma.pagamento.findUnique).mockResolvedValue(null)

    await service.processarWebhookAsync('req-123', 'payment', '111', { type: 'payment', data: { id: '111' } })

    expect(prisma.webhookLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ externalId: 'req-123', tipo: 'payment', status: 'RECEBIDO' }),
      }),
    )
    expect(prisma.webhookLog.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PROCESSADO' }) }),
    )
  })

  it('ignora silenciosamente notificação já processada (P2002 + PROCESSADO)', async () => {
    const err = Object.assign(new Error('unique'), { code: 'P2002' })
    vi.mocked(prisma.webhookLog.create).mockRejectedValue(err)
    vi.mocked(prisma.webhookLog.findUnique).mockResolvedValue({
      externalId: 'req-dup', status: 'PROCESSADO', tentativas: 0, criadoEm: new Date(),
    } as any)

    await expect(
      service.processarWebhookAsync('req-dup', 'payment', '222', {}),
    ).resolves.toBe('duplicado')

    expect(prisma.webhookLog.update).not.toHaveBeenCalled()
  })

  it('reprocessa evento em ERRO na retentativa (não perde o evento)', async () => {
    const err = Object.assign(new Error('unique'), { code: 'P2002' })
    vi.mocked(prisma.webhookLog.create).mockRejectedValue(err)
    vi.mocked(prisma.webhookLog.findUnique).mockResolvedValue({
      externalId: 'req-erro', status: 'ERRO', tentativas: 1, criadoEm: new Date(),
    } as any)
    vi.mocked(prisma.webhookLog.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked(prisma.webhookLog.update).mockResolvedValue({} as any)
    vi.mocked(mpPayment.get).mockResolvedValue(null as any)

    await expect(
      service.processarWebhookAsync('req-erro', 'payment', '222', {}),
    ).resolves.toBe('processado')
    expect(mpPayment.get).toHaveBeenCalled()
  })

  it('marca WebhookLog como ERRO quando processamento falha', async () => {
    vi.mocked(prisma.webhookLog.create).mockResolvedValue({} as any)
    vi.mocked(prisma.webhookLog.update).mockResolvedValue({} as any)
    vi.mocked(mpPayment.get).mockRejectedValue(new Error('MP offline'))

    // O erro propaga: o controller responde 500 e o MP retenta.
    await expect(
      service.processarWebhookAsync('req-err', 'payment', '333', {}),
    ).rejects.toThrow('MP offline')

    expect(prisma.webhookLog.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'ERRO', erro: 'MP offline' }) }),
    )
  })
})
