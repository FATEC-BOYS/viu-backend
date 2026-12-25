import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})
vi.mock('../../src/services/adminNotificacaoService.js', () => ({
  notificarAdminNovoChamado: vi.fn().mockResolvedValue(undefined),
}))

import prisma from '../../src/database/client.js'
import { chamadoService, telaSemToken } from '../../src/services/chamadoService.js'
import { notificacaoService } from '../../src/services/notificacaoService.js'
import { notificarAdminNovoChamado } from '../../src/services/adminNotificacaoService.js'

const db = prisma as any
const dispatch = vi.spyOn(notificacaoService, 'dispatch').mockImplementation(() => undefined)

const DONA = { id: 'dona', tipo: 'CLIENTE' }
const OUTRA = { id: 'outra', tipo: 'DESIGNER' }
const ADMIN = { id: 'adm', tipo: 'ADMIN' }

function chamado(extra: Record<string, unknown> = {}) {
  return {
    id: 'ch1', assunto: 'Link não abre', status: 'ABERTO', tela: '/links', usuarioId: DONA.id,
    criadoEm: new Date(), atualizadoEm: new Date(), resolvidoEm: null,
    usuario: { id: DONA.id, nome: 'Maria', email: 'maria@teste.com', tipo: 'CLIENTE' },
    mensagens: [
      { id: 'm1', texto: 'Não abre', doSuporte: false, criadoEm: new Date(), autor: { nome: 'Maria' } },
      { id: 'm2', texto: 'Qual link?', doSuporte: true, criadoEm: new Date(), autor: { nome: 'Alessandra' } },
    ],
    ...extra,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  db.chamado.findUnique.mockResolvedValue(chamado())
  db.chamado.updateMany.mockResolvedValue({ count: 1 })
  db.usuario.findMany.mockResolvedValue([{ id: 'adm' }, { id: 'adm2' }])
})

describe('abrir', () => {
  beforeEach(() => db.chamado.create.mockResolvedValue(chamado()))

  it('grava a primeira mensagem e avisa todos os admins', async () => {
    await chamadoService.abrir(DONA, { assunto: 'Link não abre', mensagem: 'Não abre', tela: '/links' })

    expect(db.chamado.create.mock.calls[0][0].data).toMatchObject({
      usuarioId: 'dona', tela: '/links', mensagens: { create: { texto: 'Não abre', autorId: 'dona' } },
    })
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2))
    expect(dispatch.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['adm', 'CHAMADO_ABERTO'], ['adm2', 'CHAMADO_ABERTO'],
    ])
  })

  it('e-mail que falha não derruba o chamado já gravado', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.mocked(notificarAdminNovoChamado).mockRejectedValueOnce(new Error('Resend fora'))
    await expect(chamadoService.abrir(DONA, { assunto: 'Link', mensagem: 'Oi' })).resolves.toMatchObject({ id: 'ch1' })
  })
})

it('a tela registrada nunca leva o token do convite', () => {
  expect(telaSemToken('/convites/segredo123')).toBe('/convites')
  expect(telaSemToken('/equipes/convites/segredo123')).toBe('/equipes/convites')
  expect(telaSemToken('/projetos/c123')).toBe('/projetos/c123')
})

describe('quem pode ver', () => {
  it('terceiro recebe o mesmo 404 de um chamado que não existe', async () => {
    const deTerceiro = await chamadoService.obter('ch1', OUTRA).catch((e) => e)
    db.chamado.findUnique.mockResolvedValue(null)
    const inexistente = await chamadoService.obter('ch1', OUTRA).catch((e) => e)

    expect(deTerceiro).toMatchObject({ statusCode: 404 })
    expect(deTerceiro.message).toBe(inexistente.message)
  })

  it('terceiro não consegue escrever', async () => {
    await expect(chamadoService.responder('ch1', OUTRA, 'oi')).rejects.toMatchObject({ statusCode: 404 })
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('a pessoa não vê o nome de quem atendeu nem a tela registrada', async () => {
    const visto = await chamadoService.obter('ch1', DONA)
    expect(visto.mensagens.map((m) => m.autorNome)).toEqual(['Maria', 'Suporte VIU'])
    expect(visto).not.toHaveProperty('tela')
    expect(visto).not.toHaveProperty('usuario')
  })

  it('o admin vê quem pediu, de onde, e quem respondeu', async () => {
    const visto = await chamadoService.obter('ch1', ADMIN)
    expect(visto).toMatchObject({ tela: '/links', usuario: { email: 'maria@teste.com' } })
    expect(visto.mensagens[1].autorNome).toBe('Alessandra')
  })
})

describe('a vez de quem', () => {
  it('resposta do suporte tira da fila e avisa a pessoa', async () => {
    await chamadoService.responder('ch1', ADMIN, 'Tente de novo')

    expect(db.chamadoMensagem.create.mock.calls[0][0].data).toMatchObject({ doSuporte: true, autorId: 'adm' })
    expect(db.chamado.update.mock.calls[0][0].data).toEqual({ status: 'EM_ATENDIMENTO', resolvidoEm: null })
    expect(dispatch).toHaveBeenCalledWith('dona', 'CHAMADO_RESPONDIDO', expect.any(String), expect.any(String), {
      entidadeTipo: 'CHAMADO', entidadeId: 'ch1',
    })
  })

  it('mensagem da pessoa num chamado resolvido devolve para a fila', async () => {
    db.chamado.findUnique.mockResolvedValue(chamado({ status: 'RESOLVIDO', resolvidoEm: new Date() }))
    await chamadoService.responder('ch1', DONA, 'Voltou a acontecer')

    expect(db.chamado.update.mock.calls[0][0].data).toEqual({ status: 'ABERTO', resolvidoEm: null })
    await vi.waitFor(() => expect(dispatch.mock.calls[0]?.[1]).toBe('CHAMADO_MENSAGEM'))
  })
})

describe('mudar status', () => {
  it('resolver carimba a data e avisa a pessoa', async () => {
    await chamadoService.mudarStatus('ch1', ADMIN, 'RESOLVIDO')
    expect(db.chamado.updateMany).toHaveBeenCalledWith({
      where: { id: 'ch1', status: 'ABERTO' },
      data: { status: 'RESOLVIDO', resolvidoEm: expect.any(Date) },
    })
    expect(dispatch.mock.calls[0]?.[1]).toBe('CHAMADO_RESOLVIDO')
  })

  it('segundo clique no mesmo status não avisa de novo', async () => {
    db.chamado.findUnique.mockResolvedValue(chamado({ status: 'RESOLVIDO' }))
    await chamadoService.mudarStatus('ch1', ADMIN, 'RESOLVIDO')
    expect(db.chamado.updateMany).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('não resolve por cima de uma mensagem que chegou no meio', async () => {
    db.chamado.updateMany.mockResolvedValue({ count: 0 })
    await expect(chamadoService.mudarStatus('ch1', ADMIN, 'RESOLVIDO')).rejects.toMatchObject({ statusCode: 409 })
    expect(dispatch).not.toHaveBeenCalled()
  })
})

describe('listas', () => {
  it('a da pessoa é sempre escopada por ela', async () => {
    await chamadoService.listarDaPessoa('dona', { page: 2, limit: 20 })
    expect(db.chamado.findMany.mock.calls[0][0]).toMatchObject({ where: { usuarioId: 'dona' }, skip: 20 })
    expect(db.chamado.count).toHaveBeenCalledWith({ where: { usuarioId: 'dona' } })
  })

  it('a fila do suporte começa por quem espera há mais tempo e conta todos os status', async () => {
    db.chamado.groupBy.mockResolvedValue([{ status: 'ABERTO', _count: { _all: 3 } }])
    const { porStatus } = await chamadoService.listarParaSuporte({ page: 1, limit: 20, status: 'ABERTO' })
    expect(db.chamado.findMany.mock.calls[0][0].orderBy).toEqual([{ atualizadoEm: 'asc' }, { id: 'asc' }])
    expect(porStatus).toEqual({ ABERTO: 3, EM_ATENDIMENTO: 0, RESOLVIDO: 0 })
  })
})
