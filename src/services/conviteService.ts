import { randomBytes, createHash } from 'crypto'
import prisma from '../database/client.js'
import { notificacaoService } from './notificacaoService.js'
import { Resend } from 'resend'
import { env } from '../config/env.js'
import { renderEmailViu } from '../utils/emailViu.js'
import { semQuebraDeLinha } from '../utils/html.js'

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null

const EXPIRACAO_MS = 7 * 24 * 60 * 60 * 1000 // 7 dias

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

async function sendConviteEmail(
  email: string,
  rawToken: string,
  nomeProjeto: string,
  nomeConvidadoPor: string,
): Promise<void> {
  const link = `${env.FRONTEND_URL}/convites/${rawToken}`

  if (!resend) {
    console.info(`[CONVITE] Link para ${email}: ${link}`)
    return
  }

  await resend.emails.send({
    from: env.EMAIL_FROM,
    to: email,
    subject: semQuebraDeLinha(`${nomeConvidadoPor} convidou você para o projeto "${nomeProjeto}"`),
    ...renderEmailViu({
      categoria: 'Convite',
      titulo: 'Você recebeu um convite',
      preheader: `Convite para o projeto ${nomeProjeto} no VIU.`,
      saudacao: 'Olá!',
      blocos: [
        { tipo: 'texto', texto: `${nomeConvidadoPor} convidou você para participar do projeto "${nomeProjeto}".` },
        { tipo: 'acao', rotulo: 'Ver convite', url: link },
        { tipo: 'texto', texto: 'Este convite expira em 7 dias. Se você não esperava este convite, pode ignorar este e-mail.' },
      ],
    }),
  })
}

export class ConviteService {
  async criarConvite(
    projetoId: string,
    convidadoId: string,
    convidadoPorId: string,
  ): Promise<string> {
    const [projeto, convidado, convidadoPor] = await Promise.all([
      prisma.projeto.findUnique({ where: { id: projetoId }, select: { nome: true, status: true } }),
      prisma.usuario.findUnique({ where: { id: convidadoId }, select: { id: true, email: true, ativo: true } }),
      prisma.usuario.findUnique({ where: { id: convidadoPorId }, select: { nome: true } }),
    ])

    if (!projeto) throw new Error('Projeto não encontrado')
    if (projeto.status !== 'RASCUNHO') throw new Error('Convite só pode ser criado para projetos em rascunho')
    if (!convidado) throw new Error('Usuário convidado não encontrado')
    if (!convidado.ativo) throw new Error('Usuário convidado está inativo')

    // Cancela convite pendente anterior para o mesmo projeto/usuário
    await prisma.conviteProjeto.updateMany({
      where: { projetoId, convidadoId, status: 'PENDENTE' },
      data: { status: 'CANCELADO', respondidoEm: new Date() },
    })

    const rawToken = randomBytes(32).toString('hex')
    const tokenHash = hashToken(rawToken)
    const expiraEm = new Date(Date.now() + EXPIRACAO_MS)

    await prisma.conviteProjeto.create({
      data: { projetoId, convidadoId, convidadoPorId, tokenHash, expiraEm },
    })

    sendConviteEmail(convidado.email, rawToken, projeto.nome, convidadoPor?.nome ?? 'Alguém').catch(
      (err) => console.error('[CONVITE] Falha ao enviar e-mail:', err),
    )

    return rawToken
  }

  async aceitarConvite(rawToken: string, usuarioId: string) {
    const convite = await prisma.conviteProjeto.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      select: { id: true },
    })
    if (!convite) throw new Error('Convite não encontrado ou inválido')
    return this.aceitarConvitePorId(convite.id, usuarioId)
  }

  /**
   * Aceite a partir do id do convite, para a lista de convites da interface.
   *
   * O token cru só existe no e-mail — o banco guarda o hash —, então quem
   * perdeu o e-mail não teria como responder ao convite. As checagens são as
   * mesmas do fluxo por token: só o próprio convidado responde.
   */
  async aceitarConvitePorId(conviteId: string, usuarioId: string) {
    const convite = await prisma.conviteProjeto.findUnique({
      where: { id: conviteId },
      include: { projeto: { select: { id: true, nome: true, status: true } } },
    })

    if (!convite) throw new Error('Convite não encontrado ou inválido')
    if (convite.convidadoId !== usuarioId) throw new Error('Este convite não pertence a você')
    if (convite.status !== 'PENDENTE') throw new Error('Este convite já foi respondido')
    if (convite.expiraEm < new Date()) {
      await prisma.conviteProjeto.update({
        where: { id: convite.id },
        data: { status: 'EXPIRADO', respondidoEm: new Date() },
      })
      throw new Error('Este convite expirou. Peça um novo convite para participar.')
    }
    if (convite.projeto.status !== 'RASCUNHO') {
      throw new Error('O projeto associado a este convite não está mais aguardando confirmação')
    }

    await prisma.$transaction([
      prisma.conviteProjeto.update({
        where: { id: convite.id },
        data: { status: 'ACEITO', respondidoEm: new Date() },
      }),
      prisma.projeto.update({
        where: { id: convite.projetoId },
        data: { status: 'EM_ANDAMENTO' },
      }),
    ])

    return prisma.projeto.findUnique({
      where: { id: convite.projetoId },
      select: { id: true, nome: true, status: true },
    })
  }

  async recusarConvite(rawToken: string, usuarioId: string) {
    const convite = await prisma.conviteProjeto.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      select: { id: true },
    })
    if (!convite) throw new Error('Convite não encontrado ou inválido')
    return this.recusarConvitePorId(convite.id, usuarioId)
  }

  /** Recusa a partir do id do convite — contraparte de aceitarConvitePorId. */
  async recusarConvitePorId(conviteId: string, usuarioId: string) {
    const convite = await prisma.conviteProjeto.findUnique({
      where: { id: conviteId },
      include: { projeto: { select: { id: true, status: true } } },
    })

    if (!convite) throw new Error('Convite não encontrado ou inválido')
    if (convite.convidadoId !== usuarioId) throw new Error('Este convite não pertence a você')
    if (convite.status !== 'PENDENTE') throw new Error('Este convite já foi respondido')

    /*
     * Recusar cancela o projeto — e por isso quem convidou precisa ficar
     * sabendo.
     *
     * O projeto nasce em RASCUNHO só para esperar o aceite, então não faz
     * sentido sobreviver à recusa. Mas o efeito não era contado a ninguém: o
     * designer criava um projeto, convidava, e o projeto virava CANCELADO sem
     * qualquer aviso. Conferido no app antes do conserto — e convidar de novo
     * responde "Convite só pode ser criado para projetos em rascunho", ou
     * seja, nem refazer o caminho é possível.
     */
    const [, projeto] = await prisma.$transaction([
      prisma.conviteProjeto.update({
        where: { id: convite.id },
        data: { status: 'RECUSADO', respondidoEm: new Date() },
      }),
      prisma.projeto.update({
        where: { id: convite.projetoId },
        data: { status: 'CANCELADO' },
        select: { id: true, nome: true, designerId: true },
      }),
    ])

    const quemRecusou = await prisma.usuario.findUnique({
      where: { id: usuarioId },
      select: { nome: true },
    })

    notificacaoService.dispatch(
      projeto.designerId,
      'CONVITE_RECUSADO',
      'Convite recusado — projeto cancelado',
      `${quemRecusou?.nome ?? 'A pessoa convidada'} recusou o convite do projeto "${projeto.nome}", e por isso ele foi cancelado. Para tentar de novo é preciso criar um projeto novo.`,
      { entidadeTipo: 'PROJETO', entidadeId: projeto.id },
    )
  }

  async listarConvitesPendentes(usuarioId: string) {
    // Marca expirados antes de listar
    await prisma.conviteProjeto.updateMany({
      where: { convidadoId: usuarioId, status: 'PENDENTE', expiraEm: { lt: new Date() } },
      data: { status: 'EXPIRADO', respondidoEm: new Date() },
    })

    /*
     * `select` explícito, e não `include`.
     *
     * `include` devolve todos os campos escalares do convite — inclusive
     * `tokenHash`, que ia inteiro para o navegador. O hash existe justamente
     * para o token cru NÃO ser guardado: mandá-lo de volta desfaz metade
     * disso, dá um alvo offline e não serve a nenhuma tela (o tipo que a
     * interface lê, `ConviteProjeto`, nem tem esse campo).
     *
     * O mesmo padrão já valia em `listarConvitesDoProjeto`, logo abaixo;
     * estas duas consultas é que tinham ficado para trás.
     */
    return prisma.conviteProjeto.findMany({
      where: { convidadoId: usuarioId, status: 'PENDENTE' },
      select: {
        id: true,
        status: true,
        expiraEm: true,
        criadoEm: true,
        respondidoEm: true,
        projetoId: true,
        projeto: { select: { id: true, nome: true, descricao: true } },
        convidadoPor: { select: { id: true, nome: true, email: true, tipo: true } },
      },
      orderBy: { criadoEm: 'desc' },
    })
  }

  async getConviteByToken(rawToken: string) {
    const tokenHash = hashToken(rawToken)
    // Rota PÚBLICA (`GET /convites/:token`) — quem abre o link do e-mail ainda
    // não tem sessão. Devolver `tokenHash` aqui era o pior dos dois casos.
    return prisma.conviteProjeto.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        status: true,
        expiraEm: true,
        criadoEm: true,
        respondidoEm: true,
        projetoId: true,
        projeto: { select: { id: true, nome: true, descricao: true } },
        convidadoPor: { select: { id: true, nome: true, tipo: true } },
        convidado: { select: { id: true, nome: true, tipo: true } },
      },
    })
  }
}

const _svc = new ConviteService()
export const criarConvite = (...args: Parameters<ConviteService['criarConvite']>) => _svc.criarConvite(...args)
export const aceitarConvite = (...args: Parameters<ConviteService['aceitarConvite']>) => _svc.aceitarConvite(...args)
export const recusarConvite = (...args: Parameters<ConviteService['recusarConvite']>) => _svc.recusarConvite(...args)
export const aceitarConvitePorId = (...args: Parameters<ConviteService['aceitarConvitePorId']>) => _svc.aceitarConvitePorId(...args)
export const recusarConvitePorId = (...args: Parameters<ConviteService['recusarConvitePorId']>) => _svc.recusarConvitePorId(...args)
export const listarConvitesPendentes = (...args: Parameters<ConviteService['listarConvitesPendentes']>) => _svc.listarConvitesPendentes(...args)
export const getConviteByToken = (...args: Parameters<ConviteService['getConviteByToken']>) => _svc.getConviteByToken(...args)

/**
 * Convites de um projeto, para a aba de pessoas.
 *
 * O acesso já é checado por requireProjectAccess na rota; aqui só listamos.
 * O tokenHash nunca sai — o token cru não é persistido e o hash não serve
 * para nada do lado do cliente.
 */
export async function listarConvitesDoProjeto(projetoId: string) {
  return prisma.conviteProjeto.findMany({
    where: { projetoId },
    select: {
      id: true,
      status: true,
      expiraEm: true,
      criadoEm: true,
      respondidoEm: true,
      convidado: { select: { id: true, nome: true, email: true, avatar: true } },
      convidadoPor: { select: { id: true, nome: true } },
    },
    orderBy: { criadoEm: 'desc' },
  })
}
