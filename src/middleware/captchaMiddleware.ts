import { FastifyRequest, FastifyReply } from 'fastify'
import { CaptchaAction, verificarCaptcha } from '../services/captchaService.js'

function proteger(action: CaptchaAction) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    // Antes da validação Zod: o token não entra nos dados de domínio/Prisma.
    const corpo = (request.body ?? {}) as { captchaToken?: unknown }
    const resultado = await verificarCaptcha(corpo.captchaToken, request.ip, action)
    if (!resultado.valido) {
      request.log.warn({ motivo: resultado.motivo, action }, 'Verificação CAPTCHA recusada')
      reply.status(resultado.indisponivel ? 503 : 400).send({
        codigo: resultado.indisponivel ? 'CAPTCHA_INDISPONIVEL' : 'CAPTCHA_INVALIDO',
        message: resultado.indisponivel
          ? 'A verificação de segurança está indisponível. Tente novamente em instantes.'
          : 'Não foi possível confirmar que você não é um robô. Tente de novo.',
        success: false,
      })
    }
  }
}

export const verificarCaptchaDoCadastro = proteger('register')
export const verificarCaptchaDoLogin = proteger('login')
export const verificarCaptchaDaRecuperacao = proteger('forgot')
