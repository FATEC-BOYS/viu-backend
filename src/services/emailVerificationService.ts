import crypto from 'crypto'
import { Resend } from 'resend'
import { prisma } from '../database/client.js'
import { env } from '../config/env.js'
import { criarTokenDeRecusa } from './recusaCadastroService.js'
import { semQuebraDeLinha } from '../utils/html.js'
import { renderEmailViu } from '../utils/emailViu.js'
import { buscarUsuarioPorEmail } from './usuarioService.js'

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex')
}

export async function sendVerificationEmail(usuarioId: string, email: string): Promise<void> {
  const rawToken = crypto.randomBytes(32).toString('hex')
  const hashed = hashToken(rawToken)
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000) // 24h

  await prisma.usuario.update({
    where: { id: usuarioId },
    data: { emailVerificacaoToken: hashed, emailVerificacaoExpiresAt: expiresAt },
  })

  const link = `${env.FRONTEND_URL}/verificar-email?token=${rawToken}`

  if (!resend) {
    console.info(`[EMAIL VERIFICATION] Link para ${email}: ${link}`)
    return
  }

  await resend.emails.send({
    from: env.EMAIL_FROM,
    to: email,
    subject: 'Confirme seu e-mail — VIU',
    ...renderEmailViu({
      categoria: 'Conta',
      titulo: 'Confirme seu e-mail',
      preheader: 'Seu link de confirmação do VIU está aqui.',
      saudacao: 'Olá!',
      blocos: [
        { tipo: 'texto', texto: 'Confirme seu endereço de e-mail para continuar no VIU.' },
        { tipo: 'acao', rotulo: 'Confirmar e-mail', url: link },
        { tipo: 'texto', texto: 'O link é válido por 24 horas. Se você não criou uma conta no VIU, ignore este e-mail.' },
      ],
    }),
  })
}

/**
 * O aviso para quem NÃO pediu a conta.
 *
 * Quando o designer cadastra o cliente pelo wizard, a conta nasce sem que a
 * pessoa tenha feito nada — e o e-mail que ela recebia era o de verificação
 * comum: "Olá, confirme seu endereço. Se você não criou uma conta no VIU,
 * ignore este e-mail."
 *
 * Aquela última linha era má orientação justamente no caso dela: ela não
 * criou, e ignorar não desfaz nada — a conta continua lá com o nome e o
 * telefone dela, e passa a receber convite de projeto. O e-mail também nunca
 * dizia QUEM a adicionou nem POR QUÊ, o que faz uma mensagem legítima parecer
 * golpe.
 *
 * Este aqui diz as três coisas que faltavam: quem, por quê, e o que fazer.
 * Ele reaproveita o token de verificação porque a conta nasce com uma senha
 * aleatória que ninguém conhece — confirmar o e-mail é o que abre o caminho
 * para ela definir a própria senha.
 */
export async function sendAvisoDeContaCriadaPorTerceiro(
  usuarioId: string,
  email: string,
  quemAdicionou: { nome: string; email: string },
): Promise<void> {
  const rawToken = crypto.randomBytes(32).toString('hex')
  const hashed = hashToken(rawToken)
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)

  await prisma.usuario.update({
    where: { id: usuarioId },
    data: { emailVerificacaoToken: hashed, emailVerificacaoExpiresAt: expiresAt },
  })

  const link = `${env.FRONTEND_URL}/verificar-email?token=${rawToken}`
  const definirSenha = `${env.FRONTEND_URL}/recuperar?email=${encodeURIComponent(email)}`

  /*
   * O "não fui eu" é botão, não pedido de resposta.
   *
   * Caixa de entrada de suporte não escala e não é resposta de LGPD: o direito
   * da pessoa não pode depender de alguém do outro lado ler e apagar à mão.
   */
  const tokenDeRecusa = await criarTokenDeRecusa(usuarioId)
  const naoFuiEu = `${env.FRONTEND_URL}/recusar-cadastro?token=${tokenDeRecusa}`

  if (!resend) {
    console.info(
      `[CONTA CRIADA POR TERCEIRO] ${quemAdicionou.nome} cadastrou ${email} — entrar: ${link} | não fui eu: ${naoFuiEu}`,
    )
    return
  }

  await resend.emails.send({
    from: env.EMAIL_FROM,
    to: email,
    subject: `${semQuebraDeLinha(quemAdicionou.nome)} cadastrou você no VIU`,
    ...renderEmailViu({
      categoria: 'Conta',
      titulo: 'Você foi adicionado ao VIU',
      preheader: 'Confira quem cadastrou você e como acessar sua conta.',
      saudacao: 'Olá!',
      blocos: [
        { tipo: 'texto', texto: `${quemAdicionou.nome} (${quemAdicionou.email}) cadastrou você como cliente no VIU para compartilhar artes para aprovação.` },
        { tipo: 'texto', texto: 'Você ainda não tem senha. Primeiro confirme seu e-mail e depois defina sua senha.' },
        { tipo: 'acao', rotulo: 'Confirmar meu e-mail', url: link },
        { tipo: 'acao', rotulo: 'Definir minha senha', url: definirSenha, secundaria: true },
        { tipo: 'texto', texto: `Não conhece ${quemAdicionou.nome} ou não quer essa conta? Você pode solicitar a remoção dos seus dados pelo link abaixo, válido por 7 dias.` },
        { tipo: 'acao', rotulo: 'Não fui eu — remover meus dados', url: naoFuiEu, secundaria: true },
      ],
    }),
  })
}

export async function verifyEmail(rawToken: string): Promise<void> {
  const hashed = hashToken(rawToken)

  const usuario = await prisma.usuario.findFirst({
    where: {
      emailVerificacaoToken: hashed,
      emailVerificacaoExpiresAt: { gt: new Date() },
    },
    select: { id: true, emailVerificado: true },
  })

  if (!usuario) {
    throw new Error('Este link está expirado ou já foi usado. Peça um novo para confirmar seu e-mail.')
  }

  if (usuario.emailVerificado) {
    return // idempotente — já verificado
  }

  await prisma.usuario.update({
    where: { id: usuario.id },
    data: {
      emailVerificado: true,
      emailVerificacaoToken: null,
      emailVerificacaoExpiresAt: null,
    },
  })
}

export async function resendVerificationEmail(email: string): Promise<void> {
  const usuario = await buscarUsuarioPorEmail(email, {
    id: true, emailVerificado: true, email: true,
  })

  // Sempre retorna sem revelar se o email existe
  if (!usuario || usuario.emailVerificado) return

  await sendVerificationEmail(usuario.id, usuario.email)
}
