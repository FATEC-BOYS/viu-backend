import prisma from '../database/client.js'
import { assertValidTransition, CHAMADO_TRANSITIONS } from '../utils/stateMachine.js'
import { RecusaDeRegra } from '../utils/recusaDeRegra.js'
import type { StatusChamado } from '../types/enums.js'
import { notificacaoService } from './notificacaoService.js'
import { notificarAdminNovoChamado } from './adminNotificacaoService.js'

/** Quem está falando. O papel decide de que lado da conversa a pessoa está. */
export interface Pessoa {
  id: string
  tipo: string
}

export interface AbrirChamadoInput {
  assunto: string
  mensagem: string
  tela?: string
}

export interface ListarChamadosParams {
  page: number
  limit: number
  status?: StatusChamado
}

const AUTOR = { select: { id: true, nome: true, email: true, tipo: true } } as const

/*
 * Quem não é dono recebe o mesmo "não encontrado" de um id inventado: um 403
 * confirmaria que aquele chamado existe.
 */
const naoEncontrado = () =>
  new RecusaDeRegra('Chamado não encontrado. Confira o link e tente de novo.', 404)

/*
 * O caminho também carrega segredo: `/convites/<token>` abre o convite para
 * quem o tiver. Quem atende precisa saber a tela, não o token.
 */
export function telaSemToken(tela: string): string {
  return tela.replace(/(\/convites)\/.+$/, '$1')
}

export class ChamadoService {
  async abrir(pessoa: Pessoa, dados: AbrirChamadoInput) {
    const chamado = await prisma.chamado.create({
      data: {
        assunto: dados.assunto,
        tela: dados.tela ? telaSemToken(dados.tela) : null,
        usuarioId: pessoa.id,
        mensagens: { create: { texto: dados.mensagem, autorId: pessoa.id } },
      },
      include: { usuario: AUTOR },
    })

    this.avisarAdmins(
      chamado.id,
      'CHAMADO_ABERTO',
      'Novo chamado 🛟',
      `${chamado.usuario.nome} pediu ajuda: "${chamado.assunto}".`,
    )
    // Fora do caminho da resposta: o pedido já está gravado, e e-mail que
    // falha não pode fazer a pessoa achar que ele se perdeu.
    notificarAdminNovoChamado({
      id: chamado.id,
      assunto: chamado.assunto,
      nome: chamado.usuario.nome,
      tipo: chamado.usuario.tipo,
    }).catch((erro) => console.error('[chamado] falha ao avisar a ADM por e-mail:', erro))

    return { id: chamado.id, assunto: chamado.assunto, status: chamado.status, criadoEm: chamado.criadoEm }
  }

  async listarDaPessoa(usuarioId: string, { page, limit, status }: ListarChamadosParams) {
    const where = { usuarioId, ...(status && { status }) }
    const [chamados, total] = await Promise.all([
      prisma.chamado.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        // `id` desempata: sem ordem total, a paginação repete e pula linha.
        orderBy: [{ atualizadoEm: 'desc' }, { id: 'desc' }],
        select: { id: true, assunto: true, status: true, criadoEm: true, atualizadoEm: true },
      }),
      prisma.chamado.count({ where }),
    ])
    return { chamados, total }
  }

  /**
   * A fila do suporte.
   *
   * Quem espera há mais tempo vem primeiro enquanto há o que fazer; entre os
   * resolvidos, e na lista completa, o mais recente é o que se procura.
   */
  async listarParaSuporte({ page, limit, status }: ListarChamadosParams) {
    const where = status ? { status } : {}
    const ordem = status && status !== 'RESOLVIDO' ? 'asc' : 'desc'
    const [chamados, total, grupos] = await Promise.all([
      prisma.chamado.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ atualizadoEm: ordem }, { id: ordem }],
        select: {
          id: true, assunto: true, status: true, tela: true,
          criadoEm: true, atualizadoEm: true, usuario: AUTOR,
        },
      }),
      prisma.chamado.count({ where }),
      prisma.chamado.groupBy({ by: ['status'], _count: { _all: true } }),
    ])

    const porStatus: Record<StatusChamado, number> = { ABERTO: 0, EM_ATENDIMENTO: 0, RESOLVIDO: 0 }
    for (const grupo of grupos) porStatus[grupo.status as StatusChamado] = grupo._count._all

    return { chamados, total, porStatus }
  }

  async obter(id: string, pessoa: Pessoa) {
    const chamado = await prisma.chamado.findUnique({
      where: { id },
      include: {
        usuario: AUTOR,
        mensagens: {
          orderBy: [{ criadoEm: 'asc' }, { id: 'asc' }],
          include: { autor: { select: { nome: true } } },
        },
      },
    })
    const ehAdmin = pessoa.tipo === 'ADMIN'
    if (!chamado || (!ehAdmin && chamado.usuarioId !== pessoa.id)) throw naoEncontrado()

    return {
      id: chamado.id,
      assunto: chamado.assunto,
      status: chamado.status,
      criadoEm: chamado.criadoEm,
      atualizadoEm: chamado.atualizadoEm,
      resolvidoEm: chamado.resolvidoEm,
      // De onde o pedido saiu e quem atendeu são assunto do suporte.
      ...(ehAdmin && { tela: chamado.tela, usuario: chamado.usuario }),
      mensagens: chamado.mensagens.map((m) => ({
        id: m.id,
        texto: m.texto,
        doSuporte: m.doSuporte,
        criadoEm: m.criadoEm,
        autorNome: m.doSuporte && !ehAdmin ? 'Suporte VIU' : m.autor.nome,
      })),
    }
  }

  /**
   * Responde, e a resposta move o chamado: quem falou por último define de quem
   * é a vez. Mensagem da pessoa volta para a fila (inclusive se já estava
   * resolvido); resposta do suporte tira da fila.
   */
  async responder(id: string, pessoa: Pessoa, texto: string) {
    const chamado = await prisma.chamado.findUnique({
      where: { id },
      select: { id: true, assunto: true, status: true, usuarioId: true, usuario: { select: { nome: true } } },
    })
    const ehDono = chamado?.usuarioId === pessoa.id
    if (!chamado || (!ehDono && pessoa.tipo !== 'ADMIN')) throw naoEncontrado()

    const doSuporte = !ehDono
    const status: StatusChamado = doSuporte ? 'EM_ATENDIMENTO' : 'ABERTO'

    // Juntas ou nenhuma: resposta gravada num chamado que continua na fila
    // faria outra pessoa responder de novo.
    await prisma.$transaction([
      prisma.chamadoMensagem.create({ data: { chamadoId: id, autorId: pessoa.id, texto, doSuporte } }),
      prisma.chamado.update({ where: { id }, data: { status, resolvidoEm: null } }),
    ])

    if (doSuporte) {
      notificacaoService.dispatch(
        chamado.usuarioId,
        'CHAMADO_RESPONDIDO',
        'O suporte respondeu 💬',
        `Tem resposta no seu chamado "${chamado.assunto}".`,
        { entidadeTipo: 'CHAMADO', entidadeId: id },
      )
    } else {
      this.avisarAdmins(
        id,
        'CHAMADO_MENSAGEM',
        'Nova mensagem em chamado 💬',
        `${chamado.usuario.nome} escreveu em "${chamado.assunto}".`,
      )
    }

    return this.obter(id, pessoa)
  }

  async mudarStatus(id: string, admin: Pessoa, status: StatusChamado) {
    const chamado = await prisma.chamado.findUnique({
      where: { id },
      select: { status: true, assunto: true, usuarioId: true },
    })
    if (!chamado) throw naoEncontrado()
    // Dois cliques no mesmo botão não são conflito.
    if (chamado.status === status) return this.obter(id, admin)

    assertValidTransition('Chamado', CHAMADO_TRANSITIONS, chamado.status, status)

    /*
     * O status lido entra no `where`: se a pessoa escreveu entre a leitura e
     * este clique, o chamado voltou para ABERTO e resolvê-lo agora enterraria
     * uma mensagem que ninguém leu.
     */
    const { count } = await prisma.chamado.updateMany({
      where: { id, status: chamado.status },
      data: { status, resolvidoEm: status === 'RESOLVIDO' ? new Date() : null },
    })
    if (count === 0) {
      throw new RecusaDeRegra('Este chamado mudou enquanto você olhava. Atualize e confira a conversa.')
    }

    if (status === 'RESOLVIDO') {
      notificacaoService.dispatch(
        chamado.usuarioId,
        'CHAMADO_RESOLVIDO',
        'Chamado resolvido ✅',
        `Marcamos "${chamado.assunto}" como resolvido. Se ainda precisar, é só responder por lá.`,
        { entidadeTipo: 'CHAMADO', entidadeId: id },
      )
    }

    return this.obter(id, admin)
  }

  private avisarAdmins(
    chamadoId: string,
    tipo: 'CHAMADO_ABERTO' | 'CHAMADO_MENSAGEM',
    titulo: string,
    conteudo: string,
  ): void {
    prisma.usuario
      .findMany({ where: { tipo: 'ADMIN', ativo: true }, select: { id: true } })
      .then((admins) => {
        for (const admin of admins) {
          notificacaoService.dispatch(admin.id, tipo, titulo, conteudo, {
            entidadeTipo: 'CHAMADO',
            entidadeId: chamadoId,
          })
        }
      })
      .catch((erro) => console.error('[chamado] falha ao avisar os admins:', erro))
  }
}

export const chamadoService = new ChamadoService()
