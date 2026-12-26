import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})
vi.mock('../../src/services/mercadoPagoService.js', () => ({
  mpPreApproval: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
}))
vi.mock('../../src/services/notificacaoService.js', () => ({
  notificacaoService: { dispatch: vi.fn() },
}))

import prisma from '../../src/database/client.js'
import { mpPreApproval } from '../../src/services/mercadoPagoService.js'
import { AssinaturaService } from '../../src/services/assinaturaService.js'
import { assinaturaVigente } from '../../src/services/assinaturaVigente.js'
import { RecusaDeRegra } from '../../src/utils/recusaDeRegra.js'
import { env } from '../../src/config/env.js'

const cobrancaOriginal = env.COBRANCA_ATIVA

const service = new AssinaturaService()

const GRATUITO = {
  id: 'p-gratuito',
  nome: 'Gratuito',
  tipo: 'DESIGNER',
  precoMensal: 0,
  taxaPlataforma: 0.1,
  limitesProjetos: 3,
  limitesArtes: 20,
}
const PRO = {
  id: 'p-pro',
  nome: 'Profissional',
  tipo: 'DESIGNER',
  precoMensal: 4900,
  taxaPlataforma: 0.05,
  limitesProjetos: null,
  limitesArtes: null,
}

function linha(extra: Record<string, unknown> = {}) {
  return {
    id: 'a-gratuito',
    usuarioId: 'designer1',
    planoId: GRATUITO.id,
    status: 'ATIVA',
    renovacaoAutomatica: true,
    periodoInicio: new Date(Date.now() - 86400000),
    periodoFim: null,
    mpPreapprovalId: null,
    plano: GRATUITO,
    ...extra,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  env.COBRANCA_ATIVA = true
  vi.mocked(prisma.plano.findUnique).mockResolvedValue(PRO as never)
  vi.mocked(prisma.plano.findFirst).mockResolvedValue(GRATUITO as never)
  vi.mocked(prisma.assinatura.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.assinatura.updateMany).mockResolvedValue({ count: 1 } as never)
  vi.mocked(prisma.assinatura.create).mockImplementation(
    (async (args: any) => ({ id: 'a-nova', ...args.data, plano: PRO })) as never,
  )
  vi.mocked(mpPreApproval.create).mockResolvedValue({
    id: 'mp-1',
    init_point: 'https://checkout.exemplo/mp-1',
  } as never)
  vi.mocked(mpPreApproval.update).mockResolvedValue({} as never)
})

afterEach(() => {
  env.COBRANCA_ATIVA = cobrancaOriginal
})

/*
 * O cadastro cria a linha do Gratuito como ATIVA, e `criarAssinatura`
 * recusava qualquer assinatura nova de quem já tinha uma ATIVA/PENDENTE.
 * Todo designer novo estava, portanto, impossibilitado de assinar um plano
 * pago — o upgrade é o caminho normal, não um conflito.
 */
describe('Upgrade do Gratuito para plano pago', () => {
  it('não cria checkout pago nem altera o Gratuito com a cobrança desligada', async () => {
    env.COBRANCA_ATIVA = false
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([linha()] as never)

    const erro = await service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com').catch((e) => e)

    expect(erro).toBeInstanceOf(RecusaDeRegra)
    expect(erro.statusCode).toBe(409)
    expect(mpPreApproval.create).not.toHaveBeenCalled()
    expect(prisma.assinatura.updateMany).not.toHaveBeenCalled()
    expect(prisma.assinatura.create).not.toHaveBeenCalled()
  })

  it('permite contratar o Gratuito sem chamar o Mercado Pago com a cobrança desligada', async () => {
    env.COBRANCA_ATIVA = false
    vi.mocked(prisma.plano.findUnique).mockResolvedValue(GRATUITO as never)

    const resultado = await service.criarAssinatura('designer1', GRATUITO.id, 'd@exemplo.com')

    expect(resultado.status).toBe('ATIVA')
    expect(mpPreApproval.create).not.toHaveBeenCalled()
  })

  it('cria o checkout pago e encerra o Gratuito na mesma transação', async () => {
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([linha()] as never)

    const resultado: any = await service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com')

    expect(resultado.status).toBe('PENDENTE')
    expect(resultado.planoId).toBe(PRO.id)
    expect(resultado.checkoutUrl).toBe('https://checkout.exemplo/mp-1')

    // ATIVA → CANCELADA, guardado pelo status (CAS contra clique duplo).
    const encerramento = vi.mocked(prisma.assinatura.updateMany).mock.calls[0][0] as any
    expect(encerramento.where.id).toEqual({ in: ['a-gratuito'] })
    expect(encerramento.where.status).toEqual({ in: ['ATIVA', 'PAUSADA'] })
    expect(encerramento.data).toEqual({ status: 'CANCELADA', renovacaoAutomatica: false })

    // O gateway vem antes de qualquer escrita: se ele falhar, nada mudou.
    expect(vi.mocked(mpPreApproval.create).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.assinatura.updateMany).mock.invocationCallOrder[0],
    )
    expect(prisma.$transaction).toHaveBeenCalled()
  })

  it('falha no Mercado Pago não perde o Gratuito', async () => {
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([linha()] as never)
    vi.mocked(mpPreApproval.create).mockRejectedValue(new Error('gateway fora do ar'))

    await expect(
      service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com'),
    ).rejects.toThrow('gateway fora do ar')

    // Nenhuma escrita: o Gratuito segue ATIVA, sem checkout pela metade.
    expect(prisma.assinatura.updateMany).not.toHaveBeenCalled()
    expect(prisma.assinatura.create).not.toHaveBeenCalled()
  })

  it('falha na transação desfaz o checkout no gateway e mantém o Gratuito', async () => {
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([linha()] as never)
    vi.mocked(prisma.assinatura.create).mockRejectedValue(new Error('banco recusou') as never)

    await expect(
      service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com'),
    ).rejects.toThrow('banco recusou')

    // Rollback do gateway: preapproval órfão não fica cobrando ninguém.
    expect(mpPreApproval.update).toHaveBeenCalledWith({
      id: 'mp-1',
      body: { status: 'cancelled' },
    })
  })

  it('dois upgrades simultâneos: o segundo volta atrás em vez de duplicar o checkout', async () => {
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([linha()] as never)
    // O primeiro clique já encerrou o Gratuito; o CAS do segundo acha zero.
    vi.mocked(prisma.assinatura.updateMany).mockResolvedValue({ count: 0 } as never)

    await expect(
      service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com'),
    ).rejects.toBeInstanceOf(RecusaDeRegra)

    expect(prisma.assinatura.create).not.toHaveBeenCalled()
    expect(mpPreApproval.update).toHaveBeenCalledWith({
      id: 'mp-1',
      body: { status: 'cancelled' },
    })
  })

  it('quem não tem linha nenhuma assina o pago como antes', async () => {
    const resultado: any = await service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com')

    expect(resultado.status).toBe('PENDENTE')
    expect(prisma.assinatura.updateMany).not.toHaveBeenCalled()
  })

  it('assinar o Gratuito estando nele devolve a linha atual, sem duplicar', async () => {
    vi.mocked(prisma.plano.findUnique).mockResolvedValue(GRATUITO as never)
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([linha()] as never)

    const resultado: any = await service.criarAssinatura('designer1', GRATUITO.id, 'd@exemplo.com')

    expect(resultado.id).toBe('a-gratuito')
    expect(prisma.assinatura.create).not.toHaveBeenCalled()
    expect(mpPreApproval.create).not.toHaveBeenCalled()
  })
})

describe('O que continua recusado', () => {
  it('plano pago ativo não troca direto para outro pago', async () => {
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([
      linha({ id: 'a-pro', planoId: PRO.id, plano: PRO, mpPreapprovalId: 'mp-0' }),
    ] as never)

    await expect(
      service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com'),
    ).rejects.toThrow(/já tem uma assinatura ativa do plano Profissional/)

    expect(mpPreApproval.create).not.toHaveBeenCalled()
    expect(prisma.assinatura.create).not.toHaveBeenCalled()
  })

  it('plano pago pausado também barra, dizendo que está pausado', async () => {
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([
      linha({ id: 'a-pro', planoId: PRO.id, plano: PRO, status: 'PAUSADA' }),
    ] as never)

    await expect(
      service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com'),
    ).rejects.toThrow(/assinatura pausada do plano Profissional/)
  })

  it('checkout pendente barra um novo, mesmo vindo do Gratuito', async () => {
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([
      linha({ id: 'a-pendente', planoId: PRO.id, plano: PRO, status: 'PENDENTE' }),
    ] as never)

    await expect(
      service.criarAssinatura('designer1', PRO.id, 'd@exemplo.com'),
    ).rejects.toThrow(/checkout pendente do plano Profissional/)

    expect(mpPreApproval.create).not.toHaveBeenCalled()
  })

  it('as recusas são RecusaDeRegra: 409 com a frase, não 500 genérico', async () => {
    vi.mocked(prisma.assinatura.findMany).mockResolvedValue([
      linha({ id: 'a-pro', planoId: PRO.id, plano: PRO }),
    ] as never)

    const erro = await service
      .criarAssinatura('designer1', PRO.id, 'd@exemplo.com')
      .catch((e) => e)

    expect(erro).toBeInstanceOf(RecusaDeRegra)
    expect(erro.statusCode).toBe(409)
  })
})

/*
 * Sem saída para o checkout abandonado, o upgrade virava armadilha: o
 * pendente barrava tudo e não podia ser cancelado.
 */
describe('Cancelar o checkout pendente', () => {
  it('encerra o pendente no gateway e no banco, voltando ao Gratuito', async () => {
    env.COBRANCA_ATIVA = false
    vi.mocked(prisma.assinatura.findUnique).mockResolvedValue(
      linha({
        id: 'a-pendente',
        planoId: PRO.id,
        plano: PRO,
        status: 'PENDENTE',
        mpPreapprovalId: 'mp-1',
      }) as never,
    )
    vi.mocked(prisma.assinatura.update).mockResolvedValue({ id: 'a-pendente' } as never)

    await service.cancelarAssinatura('a-pendente', 'designer1')

    expect(mpPreApproval.update).toHaveBeenCalledWith({
      id: 'mp-1',
      body: { status: 'cancelled' },
    })
    const escrita = vi.mocked(prisma.assinatura.update).mock.calls[0][0] as any
    expect(escrita.data.status).toBe('CANCELADA')
  })
})

/*
 * `assinaturaVigente` responde pela taxa e pelos tetos. Checkout aberto
 * não pode valer como plano pago antes de o webhook confirmar pagamento.
 */
describe('Vigência durante o checkout', () => {
  it('pendente devolve a linha, mas o plano em vigor segue o Gratuito', async () => {
    vi.mocked(prisma.assinatura.findFirst).mockResolvedValue(
      linha({ id: 'a-pendente', planoId: PRO.id, plano: PRO, status: 'PENDENTE' }) as never,
    )

    const v = await assinaturaVigente('designer1')

    expect(v.assinatura?.status).toBe('PENDENTE')
    expect(v.assinatura?.plano.nome).toBe('Profissional')
    expect(v.plano?.nome).toBe('Gratuito')
    expect(v.plano?.limitesProjetos).toBe(3)
  })
})
