import { createHmac, randomInt, timingSafeEqual } from 'crypto'
import { Resend } from 'resend'
import prisma from '../database/client.js'
import { env, getJWTSecret } from '../config/env.js'
import { semQuebraDeLinha } from '../utils/html.js'
import { renderEmailViu } from '../utils/emailViu.js'
import { LinkService } from './linkService.js'
import { UsuarioService } from './usuarioService.js'

/**
 * A entrada do cliente pelo link da arte, com um código no e-mail.
 *
 * Quem apresenta o cliente ao VIU é o designer, que informa o e-mail ao criar o
 * projeto — a conta já existe quando o link chega. Mandar essa pessoa para o
 * cadastro criava uma SEGUNDA conta, sem projeto e sem nada para fazer, e a
 * aprovação continuava no nome da primeira.
 *
 * O código vai só para o e-mail que o designer cadastrou. Quem recebeu o link
 * encaminhado vê a arte, mas não entra no lugar do cliente.
 */

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null
const linkService = new LinkService()
const usuarioService = new UsuarioService()

const MINUTO_MS = 60 * 1000
const HORA_MS = 60 * MINUTO_MS

/** Regras do código. Exportadas para os testes lerem daqui, não repetirem. */
export const REGRAS_CODIGO = {
  validadeMs: 10 * MINUTO_MS,
  maxTentativas: 5,
  /** Entre um envio e outro: dois toques no botão não são dois e-mails. */
  intervaloMs: MINUTO_MS,
  /** Um link encaminhável não pode virar forma de encher a caixa de alguém. */
  maxPorHora: 5,
  maxPorDia: 10,
} as const

export type MotivoAcessoNegado =
  | 'EXIGE_LOGIN'
  | 'CONTA_INDISPONIVEL'
  | 'MUITOS_CODIGOS'
  | 'CODIGO_INVALIDO'
  | 'EMAIL_INDISPONIVEL'

/** Tipado: quem escolhe o status é o `codigo`, não a frase, que é copy. */
export class AcessoNegadoError extends Error {
  constructor(readonly codigo: MotivoAcessoNegado, mensagem: string) {
    super(mensagem)
    this.name = 'AcessoNegadoError'
  }
}

/** HMAC e não hash simples: são só um milhão de códigos possíveis. */
function hashDoCodigo(linkId: string, usuarioId: string, codigo: string): string {
  return createHmac('sha256', getJWTSecret())
    .update(`codigo-acesso:${linkId}:${usuarioId}:${codigo}`)
    .digest('hex')
}

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/**
 * `maria@gmail.com` → `m•••@gmail.com`.
 *
 * O bastante para o dono se reconhecer. O link circula, então o endereço
 * inteiro nunca sai daqui.
 */
export function mascararEmail(email: string): string {
  const arroba = email.lastIndexOf('@')
  if (arroba < 1) return '•••'
  return `${email[0]}•••${email.slice(arroba)}`
}

/** O cliente do link, se ele pode entrar por código. */
async function clienteQuePodeEntrar(token: string) {
  const { linkId, arteNome, cliente } = await linkService.clienteDoToken(token)

  if (!cliente.ativo || cliente.excluidoEm) {
    throw new AcessoNegadoError(
      'CONTA_INDISPONIVEL',
      'A conta ligada a esta arte não está mais ativa. Fale com quem te mandou o link.',
    )
  }
  /*
   * Código só abre conta de CLIENTE sem segundo fator.
   *
   * Designer também pode ser cliente de outro designer, e a conta dele guarda
   * a carteira e o dinheiro; e quem ligou o 2FA pediu mais do que um e-mail.
   * Nos dois casos o código seria um atalho por baixo da proteção da conta.
   */
  if (cliente.tipo !== 'CLIENTE' || cliente.twoFactorEnabled) {
    throw new AcessoNegadoError('EXIGE_LOGIN', 'Esta conta entra com e-mail e senha.')
  }
  return { linkId, arteNome, cliente }
}

async function enviarEmail(email: string, codigo: string, arteNome: string): Promise<void> {
  if (!resend) {
    // Em produção, código no log é credencial no log. Fora dela é o único
    // jeito de testar sem provedor, como nos outros e-mails do produto.
    if (env.NODE_ENV === 'production') throw new Error('RESEND_API_KEY ausente')
    console.info(`[CÓDIGO DE ACESSO] ${email}: ${codigo}`)
    return
  }

  const minutos = REGRAS_CODIGO.validadeMs / MINUTO_MS
  const { error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to: email,
    subject: `${codigo} é o seu código no VIU`,
    ...renderEmailViu({
      categoria: 'Acesso',
      titulo: 'Seu código de acesso',
      preheader: 'Use o código para comentar e aprovar no VIU.',
      saudacao: 'Olá!',
      blocos: [
        { tipo: 'texto', texto: `Use este código para comentar e aprovar ${semQuebraDeLinha(arteNome)}.` },
        { tipo: 'codigo', codigo },
        { tipo: 'texto', texto: `Ele vale por ${minutos} minutos. Não passe para ninguém: é com ele que a aprovação sai no seu nome.` },
        { tipo: 'texto', texto: 'Se não foi você que pediu, pode ignorar este e-mail.' },
      ],
    }),
  })
  // O SDK devolve a falha em vez de lançar. Sem isto a tela diria "enviamos".
  if (error) throw new Error(`Resend: ${error.message}`)
}

export async function enviarCodigo(token: string) {
  const { linkId, arteNome, cliente } = await clienteQuePodeEntrar(token)
  const agora = Date.now()

  const recentes = await prisma.codigoAcesso.findMany({
    where: { usuarioId: cliente.id, criadoEm: { gt: new Date(agora - 24 * HORA_MS) } },
    orderBy: { criadoEm: 'desc' },
    select: { linkId: true, criadoEm: true, encerradoEm: true, expiraEm: true },
  })

  const resposta = (criadoEm: number) => ({
    email: mascararEmail(cliente.email),
    reenviarEmSegundos: Math.max(0, Math.ceil((criadoEm + REGRAS_CODIGO.intervaloMs - agora) / 1000)),
  })

  // Acabou de pedir, por este mesmo link: o código que está na caixa dela
  // ainda vale. Mandar outro invalidaria o que ela está prestes a digitar.
  const vivo = recentes.find(
    (c: { linkId: string; criadoEm: Date; encerradoEm: Date | null }) =>
      c.linkId === linkId && !c.encerradoEm && c.criadoEm.getTime() > agora - REGRAS_CODIGO.intervaloMs,
  )
  if (vivo) return resposta(vivo.criadoEm.getTime())

  const naUltimaHora = recentes.filter((c: { criadoEm: Date }) => c.criadoEm.getTime() > agora - HORA_MS)
  if (naUltimaHora.length >= REGRAS_CODIGO.maxPorHora || recentes.length >= REGRAS_CODIGO.maxPorDia) {
    throw new AcessoNegadoError(
      'MUITOS_CODIGOS',
      'Já enviamos vários códigos para este e-mail. Confira o spam ou tente de novo mais tarde.',
    )
  }

  const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const [, criado] = await prisma.$transaction([
    prisma.codigoAcesso.updateMany({
      where: { usuarioId: cliente.id, linkId, encerradoEm: null },
      data: { encerradoEm: new Date(agora) },
    }),
    prisma.codigoAcesso.create({
      data: {
        usuarioId: cliente.id,
        linkId,
        codigoHash: hashDoCodigo(linkId, cliente.id, codigo),
        expiraEm: new Date(agora + REGRAS_CODIGO.validadeMs),
      },
      select: { id: true },
    }),
  ])

  try {
    await enviarEmail(cliente.email, codigo, arteNome)
  } catch (erro) {
    // Código que não chegou não pode segurar o próximo pedido — mas continua
    // contando na cota: apagar a linha deixaria insistir sem limite.
    await prisma.codigoAcesso.update({
      where: { id: criado.id },
      data: { encerradoEm: new Date() },
    })
    console.error('[CÓDIGO DE ACESSO] Falha ao enviar e-mail:', (erro as Error)?.message)
    throw new AcessoNegadoError(
      'EMAIL_INDISPONIVEL',
      'Não conseguimos enviar o código agora. Tente de novo em alguns minutos.',
    )
  }

  return resposta(agora)
}

export async function entrarComCodigo(token: string, codigo: string) {
  const { linkId, cliente } = await clienteQuePodeEntrar(token)
  const invalido = () =>
    new AcessoNegadoError('CODIGO_INVALIDO', 'Código incorreto ou vencido. Confira os números ou peça outro.')

  const registro = await prisma.codigoAcesso.findFirst({
    where: { usuarioId: cliente.id, linkId, encerradoEm: null, expiraEm: { gt: new Date() } },
    orderBy: { criadoEm: 'desc' },
    select: { id: true, codigoHash: true },
  })
  if (!registro) throw invalido()

  /*
   * Conta a tentativa ANTES de conferir, e no banco.
   *
   * Ler o contador, comparar e depois somar deixaria cem requisições
   * simultâneas passarem todas com "zero tentativas".
   */
  const { count: podeTentar } = await prisma.codigoAcesso.updateMany({
    where: { id: registro.id, encerradoEm: null, tentativas: { lt: REGRAS_CODIGO.maxTentativas } },
    data: { tentativas: { increment: 1 } },
  })
  if (podeTentar === 0) throw invalido()

  if (!iguais(registro.codigoHash, hashDoCodigo(linkId, cliente.id, codigo))) throw invalido()

  // Compare-and-set: o mesmo código em duas abas abre uma sessão, não duas.
  const { count: usou } = await prisma.codigoAcesso.updateMany({
    where: { id: registro.id, encerradoEm: null },
    data: { encerradoEm: new Date() },
  })
  if (usou === 0) throw invalido()

  // Leu o código na caixa de entrada: o e-mail está provado.
  await prisma.usuario.updateMany({
    where: { id: cliente.id, emailVerificado: false },
    data: { emailVerificado: true, emailVerificacaoToken: null, emailVerificacaoExpiresAt: null },
  })

  return usuarioService.abrirSessao(cliente.id)
}
