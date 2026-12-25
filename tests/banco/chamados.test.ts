/**
 * O chamado inteiro contra Postgres de verdade: a conversa muda de lado, a
 * fila acompanha, e excluir a conta leva a conversa junto.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { chamadoService } from '../../src/services/chamadoService.js'
import { UsuarioService } from '../../src/services/usuarioService.js'

const prisma = new PrismaClient()
const PESSOA = { id: 'cdb-chamado-pessoa', tipo: 'DESIGNER' }
const OUTRA = { id: 'cdb-chamado-outra', tipo: 'DESIGNER' }
const ADMIN = { id: 'cdb-chamado-admin', tipo: 'ADMIN' }
const IDS = [PESSOA.id, OUTRA.id, ADMIN.id]

const limpar = () => prisma.usuario.deleteMany({ where: { id: { in: IDS } } })

beforeAll(async () => {
  await limpar()
  await prisma.usuario.createMany({
    data: [PESSOA, OUTRA, ADMIN].map((p) => ({ ...p, email: `${p.id}@teste.com`, nome: p.id })),
  })
})
afterAll(async () => { await limpar(); await prisma.$disconnect() })

describe('chamado no banco', () => {
  it('abre, é respondido, resolvido e reaberto', async () => {
    const { id } = await chamadoService.abrir(PESSOA, { assunto: 'Link', mensagem: 'Não abre', tela: '/links' })

    const respondido = await chamadoService.responder(id, ADMIN, 'Qual link?')
    expect(respondido).toMatchObject({ status: 'EM_ATENDIMENTO', tela: '/links' })

    const resolvido = await chamadoService.mudarStatus(id, ADMIN, 'RESOLVIDO')
    expect(resolvido.resolvidoEm).toBeInstanceOf(Date)

    const reaberto = await chamadoService.responder(id, PESSOA, 'Voltou')
    expect(reaberto).toMatchObject({ status: 'ABERTO', resolvidoEm: null })
    expect(reaberto.mensagens.map((m) => [m.doSuporte, m.texto])).toEqual([
      [false, 'Não abre'], [true, 'Qual link?'], [false, 'Voltou'],
    ])

    const { chamados } = await chamadoService.listarParaSuporte({ page: 1, limit: 50, status: 'ABERTO' })
    expect(chamados.map((c) => c.id)).toContain(id)
    expect((await chamadoService.listarDaPessoa(OUTRA.id, { page: 1, limit: 20 })).total).toBe(0)
  })

  it('excluir a conta apaga os chamados e as mensagens', async () => {
    await new UsuarioService().deactivateUsuario(PESSOA.id)
    expect(await prisma.chamado.count({ where: { usuarioId: PESSOA.id } })).toBe(0)
    expect(await prisma.chamadoMensagem.count({ where: { autorId: { in: IDS } } })).toBe(0)
  })
})
