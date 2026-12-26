import { randomBytes, createHash } from 'crypto'
import bcrypt from 'bcryptjs'
import prisma from '../database/client.js'
import { env } from '../config/env.js'
import { Resend } from 'resend'
import { renderEmailViu } from '../utils/emailViu.js'
import { buscarUsuarioPorEmail } from './usuarioService.js'

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000 // 1 hour

function getResend(): Resend | null {
  if (!env.RESEND_API_KEY) return null
  return new Resend(env.RESEND_API_KEY)
}

export class PasswordResetService {
  async requestReset(email: string): Promise<void> {
    const usuario = await buscarUsuarioPorEmail(email, {
      id: true, nome: true, ativo: true, senha: true, email: true,
    })

    // Always respond the same way — don't reveal if email is registered
    if (!usuario || !usuario.ativo || !usuario.senha) return

    const rawToken = randomBytes(32).toString('hex')
    /*
     * SHA-256, não bcrypt: o token tem 32 bytes de entropia (não é senha) e
     * o hash determinístico permite buscar direto pelo índice único. Com
     * bcrypt, cada reset varria TODOS os tokens pendentes comparando um a
     * um — custo que cresce com a base e um oráculo de tempo de quebra.
     */
    const hashedToken = createHash('sha256').update(rawToken).digest('hex')
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS)

    await prisma.usuario.update({
      where: { id: usuario.id },
      data: {
        passwordResetToken: hashedToken,
        passwordResetExpiresAt: expiresAt,
      },
    })

    const resetUrl = `${env.FRONTEND_URL}/reset?token=${rawToken}`

    const resend = getResend()
    if (!resend) {
      // Dev fallback: log the link so developers can test without a real API key
      console.log(`[DEV] Password reset link for ${usuario.email}: ${resetUrl}`)
      return
    }

    await resend.emails.send({
      from: env.EMAIL_FROM,
      to: usuario.email,
      subject: 'Redefinição de senha — VIU',
      ...renderEmailViu({
        categoria: 'Conta',
        titulo: 'Redefina sua senha',
        preheader: 'Recebemos uma solicitação de redefinição de senha no VIU.',
        saudacao: `Olá, ${usuario.nome}!`,
        blocos: [
          { tipo: 'texto', texto: 'Recebemos uma solicitação para redefinir a senha da sua conta VIU.' },
          { tipo: 'acao', rotulo: 'Redefinir senha', url: resetUrl },
          { tipo: 'texto', texto: 'Este link expira em 1 hora. Se você não solicitou a alteração, ignore este e-mail. Sua senha permanece a mesma.' },
        ],
      }),
    })
  }

  async resetPassword(rawToken: string, newPassword: string): Promise<void> {
    const hashedToken = createHash('sha256').update(rawToken).digest('hex')
    const usuario = await prisma.usuario.findFirst({
      where: {
        passwordResetToken: hashedToken,
        passwordResetExpiresAt: { gt: new Date() },
      },
      select: { id: true },
    })
    if (!usuario) {
      throw new Error('Este link está expirado ou já foi usado. Peça um novo para redefinir sua senha.')
    }

    const newHash = await bcrypt.hash(newPassword, 10)

    /*
     * Consumo atômico: o updateMany só escreve se o token ainda for o mesmo.
     * Dois resets simultâneos com o mesmo link — um ganha, o outro recebe
     * count 0. Senha nova e revogação das sessões na mesma transação.
     */
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.usuario.updateMany({
        where: { id: usuario.id, passwordResetToken: hashedToken },
        data: {
          senha: newHash,
          passwordResetToken: null,
          passwordResetExpiresAt: null,
        },
      })
      if (count === 0) throw new Error('Este link está expirado ou já foi usado. Peça um novo para redefinir sua senha.')
      await tx.sessao.updateMany({
        where: { usuarioId: usuario.id, ativo: true },
        data: { ativo: false },
      })
    })
  }
}

