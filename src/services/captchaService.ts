import { env } from '../config/env.js'

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const TIMEOUT_MS = 5000
export type CaptchaAction = 'register' | 'login' | 'forgot'

export interface ResultadoCaptcha {
  valido: boolean
  motivo?: string
  indisponivel?: boolean
}

export async function verificarCaptcha(
  token: unknown,
  ip?: string,
  action: CaptchaAction = 'register',
): Promise<ResultadoCaptcha> {
  const enabled = action === 'register' ? env.CAPTCHA_ENABLED : env.CAPTCHA_AUTH_ENABLED
  if (!enabled) return { valido: true }
  if (typeof token !== 'string' || !token.trim() || token.length > 2048) {
    return { valido: false, motivo: 'captcha ausente ou inválido' }
  }
  const corpo = new URLSearchParams({
    secret: env.TURNSTILE_SECRET_KEY as string,
    response: token,
  })
  if (ip) corpo.set('remoteip', ip)
  try {
    const resposta = await fetch(SITEVERIFY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: corpo,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!resposta.ok) return { valido: false, motivo: 'siteverify indisponível', indisponivel: true }
    const dados = (await resposta.json()) as {
      success?: boolean
      hostname?: string
      action?: string
    }
    const hostnames = env.ALLOWED_ORIGINS.split(',').flatMap(origin => {
      try { return [new URL(origin.trim()).hostname] } catch { return [] }
    })
    // Cadastro legado ainda não inclui action. Quando a proteção de login
    // for ativada, os clientes atualizados já enviarão action em todas as telas.
    const actionValida = dados?.action === action ||
      (action === 'register' && !env.CAPTCHA_AUTH_ENABLED && !dados?.action)
    if (dados?.success === true && hostnames.includes(dados.hostname ?? '') && actionValida) {
      return { valido: true }
    }
    return { valido: false, motivo: 'desafio recusado' }
  } catch {
    // Fail closed: uma indisponibilidade não prova que o desafio foi resolvido.
    return { valido: false, motivo: 'siteverify indisponível', indisponivel: true }
  }
}
