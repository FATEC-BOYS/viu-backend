import { FastifyRequest, FastifyReply } from 'fastify'
import { PasswordResetService } from '../services/passwordResetService.js'
import { verifyEmail, resendVerificationEmail } from '../services/emailVerificationService.js'
import { UsuarioService, RefreshTokenInvalidoError, verificarDesafio2FA } from '../services/usuarioService.js'
import { TwoFactorService } from '../services/twoFactorService.js'
import {
  definirCookiesDeSessao,
  limparCookiesDeSessao,
  lerRefreshTokenDaRequisicao,
  lerTokenDaRequisicao,
} from '../utils/authCookies.js'
import { erroInterno } from '../utils/erroInterno.js'
import { comFlagFinanceiro } from '../middleware/financeiroMiddleware.js'

const passwordResetService = new PasswordResetService()
const usuarioService = new UsuarioService()
const twoFactorService = new TwoFactorService()

export async function forgotPassword(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { email } = request.body as { email: string }

    // Fire-and-forget: never reveal whether the email is registered
    passwordResetService.requestReset(email).catch((erro) => {
      request.log.error({ err: erro }, 'Falha ao enviar email de recuperação de senha')
    })

    reply.send({
      message: 'Se o e-mail estiver cadastrado, você receberá um link em breve.',
      success: true,
    })
  } catch (erro) {
    // A resposta é sempre a mesma para não revelar se o email existe; o log
    // fica só no servidor.
    request.log.error({ err: erro }, 'Falha ao processar pedido de recuperação de senha')
    reply.send({
      message: 'Se o e-mail estiver cadastrado, você receberá um link em breve.',
      success: true,
    })
  }
}

export async function resetPassword(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { token, password } = request.body as { token: string; password: string }

    await passwordResetService.resetPassword(token, password)

    reply.send({
      message: 'Senha redefinida com sucesso. Faça login com sua nova senha.',
      success: true,
    })
  } catch (error: any) {
    if (error.message.includes('inválido') || error.message.includes('expirado')) {
      reply.status(400).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao redefinir senha')
  }
}

export async function verifyEmailHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { token } = request.query as { token?: string }
    if (!token || token.length !== 64) {
      reply.status(400).send({ message: 'Este link de confirmação não vale mais. Peça um novo para continuar.', success: false })
      return
    }
    await verifyEmail(token)
    reply.send({ message: 'E-mail verificado com sucesso.', success: true })
  } catch (error: any) {
    if (error.message.includes('inválido') || error.message.includes('expirado')) {
      reply.status(400).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao verificar e-mail')
  }
}

export async function resendVerification(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const { email } = request.body as { email: string }
  resendVerificationEmail(email).catch(() => {})
  reply.send({ message: 'Se o e-mail estiver pendente de verificação, você receberá um novo link.', success: true })
}

export async function refreshTokenHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    // Navegador manda pelo cookie; script ou integração pode mandar no corpo.
    const refreshToken = lerRefreshTokenDaRequisicao(request)
    if (!refreshToken) {
      reply.status(401).send({ message: 'Sua sessão expirou. Faça login de novo.', success: false })
      return
    }
    const { token, refreshToken: novoRefresh, expiresAt, refreshExpiresAt, usuario } =
      await usuarioService.refresh(refreshToken)

    definirCookiesDeSessao(reply, { token, refreshToken: novoRefresh }, { expiresAt, refreshExpiresAt })

    // Sem token no corpo: um XSS que chamasse /auth/refresh levaria embora um
    // par de tokens de longa duração, anulando o ganho do HttpOnly.
    reply.send({ data: { usuario: comFlagFinanceiro(usuario) }, success: true })
  } catch (error: any) {
    // Não apagar cookies: outra requisição ou aba pode ter renovado a sessão.
    // Só uma credencial realmente recusada é 401. Falhas de banco/storage são
    // temporárias e não devem mandar o navegador para o login.
    if (error instanceof RefreshTokenInvalidoError) {
      reply.status(401).send({ message: error.message, success: false })
      return
    }
    request.log.error({ err: error }, 'Falha temporária ao renovar sessão')
    reply.header('Retry-After', '3').status(503).send({
      message: 'Não foi possível renovar sua sessão agora. Tente novamente.',
      success: false,
    })
  }
}

export async function logoutHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const credencial = lerTokenDaRequisicao(request)
    const refresh = lerRefreshTokenDaRequisicao(request)
    if (credencial || refresh) {
      // Sem cookie de acesso (vencido, o navegador não envia) o refresh é o
      // que ainda mantém a sessão viva — revogar só o acesso deixava o
      // "sair" sem efeito no servidor.
      await usuarioService.logout(credencial?.token ?? '', refresh)
    }
  } catch (erro) {
    // Sempre responde sucesso — a limpeza do lado do cliente acontece de todo
    // jeito. Mas uma sessão que não morre no servidor é problema, e sem log
    // isso passava batido.
    request.log.error({ err: erro }, 'Falha ao revogar sessão no logout')
  }
  limparCookiesDeSessao(reply)
  reply.send({ message: 'Você saiu da sua conta.', success: true })
}

export async function twoFactorLoginHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { desafio2FA, userId: userIdInformado, code } = request.body as {
      desafio2FA: string
      userId?: string
      code: string
    }

    // O usuário sai do desafio assinado, não do corpo: userId solto não
    // prova que a senha foi apresentada.
    const userId = await verificarDesafio2FA(desafio2FA)
    if (userIdInformado && userIdInformado !== userId) {
      reply.status(400).send({ message: 'Desafio de 2FA inválido ou expirado. Faça login novamente.', success: false })
      return
    }

    const verified = await twoFactorService.verifyTwoFactorCode(userId, code)
    if (!verified.valid) {
      reply.status(400).send({ message: 'Código incorreto. Confira o código do aplicativo autenticador e tente de novo.', success: false })
      return
    }

    const { token, refreshToken, expiresAt, refreshExpiresAt, usuario } =
      await usuarioService.completeTwoFactorLogin(userId)

    definirCookiesDeSessao(reply, { token, refreshToken }, { expiresAt, refreshExpiresAt })
    reply.send({ data: { usuario: comFlagFinanceiro(usuario) }, success: true })
  } catch (error: any) {
    // Só a recusa conhecida viaja; o resto é falha nossa e a mensagem dela
    // pode carregar detalhe interno (banco, biblioteca) para a tela de login.
    if (typeof error?.message === 'string' && error.message.startsWith('Desafio de 2FA')) {
      reply.status(400).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro na verificação em duas etapas')
  }
}
