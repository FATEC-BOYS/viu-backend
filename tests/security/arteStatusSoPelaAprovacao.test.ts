import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ArteService } from '../../src/services/arteService.js'
import { updateArte } from '../../src/controllers/arteController.js'
import { RecusaDeRegra } from '../../src/utils/recusaDeRegra.js'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})

import prisma from '../../src/database/client.js'

/**
 * O designer não aprova a própria arte.
 *
 * `ArteService.updateArte` aceitava `status` de qualquer participante e só
 * conferia se a transição existia na máquina de estados. EM_ANALISE →
 * APROVADO existe — é a transição da decisão do cliente —, então bastava
 * `PUT /artes/:id` com `{ status: 'APROVADO' }` para pular o fluxo de
 * aprovação inteiro: sem cliente, sem registro de decisão, sem carimbo.
 * O controller filtrava o campo, mas o service é a autoridade final, e é
 * nele que a recusa mora agora. O PUT devolve 400 em vez do 200 silencioso
 * de antes, para quem tentou decidir por ali saber que não decidiu.
 */

const DESIGNER = 'designer-1'
const CLIENTE = 'cliente-1'
const ARTE_EM_ANALISE = {
  id: 'arte-1',
  nome: 'Logo v1',
  status: 'EM_ANALISE',
  projeto: { designerId: DESIGNER, clienteId: CLIENTE },
}

const service = new ArteService()

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.arte.findUnique).mockResolvedValue(ARTE_EM_ANALISE as any)
  vi.mocked(prisma.arte.update).mockResolvedValue({ ...ARTE_EM_ANALISE } as any)
})

describe('ArteService.updateArte — status só pelo fluxo de aprovação', () => {
  it('designer não aprova a própria arte pela edição', async () => {
    const erro = await service
      .updateArte('arte-1', { status: 'APROVADO' }, DESIGNER)
      .catch((e) => e)

    expect(erro).toBeInstanceOf(RecusaDeRegra)
    expect(erro.statusCode).toBe(400)
    expect(erro.message).toContain('quem aprova ou recusa é o cliente')
    // Nada foi gravado: a arte continua em análise.
    expect(prisma.arte.update).not.toHaveBeenCalled()
  })

  it('nenhum participante muda o status pela edição — nem cliente, nem admin', async () => {
    // A decisão do cliente tem caminho próprio (aprovacaoService), que
    // registra quem decidiu e quando. Por aqui, nem ele.
    await expect(
      service.updateArte('arte-1', { status: 'APROVADO' }, CLIENTE),
    ).rejects.toBeInstanceOf(RecusaDeRegra)
    await expect(
      service.updateArte('arte-1', { status: 'REJEITADO' }, DESIGNER),
    ).rejects.toBeInstanceOf(RecusaDeRegra)
    await expect(
      service.updateArte('arte-1', { status: 'APROVADO' }, 'admin-1', true),
    ).rejects.toBeInstanceOf(RecusaDeRegra)
    expect(prisma.arte.update).not.toHaveBeenCalled()
  })

  it('arte recusada não volta para análise pela edição', async () => {
    // Voltar para EM_ANALISE é enviar nova versão (arteVersaoService), não
    // reescrever o status da entrega recusada.
    vi.mocked(prisma.arte.findUnique).mockResolvedValue({
      ...ARTE_EM_ANALISE,
      status: 'REJEITADO',
    } as any)

    await expect(
      service.updateArte('arte-1', { status: 'EM_ANALISE' }, DESIGNER),
    ).rejects.toBeInstanceOf(RecusaDeRegra)
    expect(prisma.arte.update).not.toHaveBeenCalled()
  })

  it('edição legítima de nome e descrição continua funcionando', async () => {
    await service.updateArte(
      'arte-1',
      { nome: 'Logo final', descricao: 'Versão para o cliente' },
      DESIGNER,
    )

    expect(prisma.arte.update).toHaveBeenCalledWith({
      where: { id: 'arte-1' },
      data: { nome: 'Logo final', descricao: 'Versão para o cliente' },
    })
  })

  it('status igual ao atual não trava a edição — e não é regravado', async () => {
    // Cliente que devolve o objeto inteiro (nome + status sem mudar) não
    // pode tropeçar na recusa: não houve tentativa de decidir nada.
    await service.updateArte(
      'arte-1',
      { nome: 'Logo final', status: 'EM_ANALISE' },
      DESIGNER,
    )

    expect(prisma.arte.update).toHaveBeenCalledWith({
      where: { id: 'arte-1' },
      data: { nome: 'Logo final' },
    })
  })

  it('outros campos da linha não são editáveis por aqui', async () => {
    await service.updateArte(
      'arte-1',
      { nome: 'Logo final', versao: 99, projetoId: 'outro', autorId: 'outro' },
      DESIGNER,
    )

    expect(prisma.arte.update).toHaveBeenCalledWith({
      where: { id: 'arte-1' },
      data: { nome: 'Logo final' },
    })
  })
})

describe('ArteService.createArte — arte não nasce aprovada', () => {
  it('recusa criar arte já APROVADO', async () => {
    vi.mocked(prisma.projeto.findUnique).mockResolvedValue({ id: 'p1' } as any)
    vi.mocked(prisma.usuario.findUnique).mockResolvedValue({ id: DESIGNER } as any)

    const erro = await service
      .createArte({ projetoId: 'p1', autorId: DESIGNER, status: 'APROVADO' })
      .catch((e) => e)

    expect(erro).toBeInstanceOf(RecusaDeRegra)
    expect(erro.statusCode).toBe(400)
    expect(prisma.arte.create).not.toHaveBeenCalled()
  })
})

describe('PUT /artes/:id (controller) — tentativa de autoaprovação', () => {
  function montar(body: any, usuarioId = DESIGNER) {
    const request: any = {
      params: { id: 'arte-1' },
      body,
      usuario: { id: usuarioId, tipo: 'DESIGNER' },
      log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    }
    const reply: any = {
      statusCode: 200,
      payload: undefined,
      status(codigo: number) {
        this.statusCode = codigo
        return this
      },
      send(payload: any) {
        this.payload = payload
        return this
      },
    }
    return { request, reply }
  }

  it('designer mandando status APROVADO recebe 400 e a arte não muda', async () => {
    const { request, reply } = montar({ status: 'APROVADO' })

    await updateArte(request, reply)

    expect(reply.statusCode).toBe(400)
    expect(reply.payload.success).toBe(false)
    expect(reply.payload.message).toContain('quem aprova ou recusa é o cliente')
    expect(prisma.arte.update).not.toHaveBeenCalled()
  })

  it('renomear pela mesma rota continua dando 200', async () => {
    const { request, reply } = montar({ nome: 'Logo final' })

    await updateArte(request, reply)

    expect(reply.statusCode).toBe(200)
    expect(reply.payload.success).toBe(true)
    expect(prisma.arte.update).toHaveBeenCalledWith({
      where: { id: 'arte-1' },
      data: { nome: 'Logo final' },
    })
  })
})
