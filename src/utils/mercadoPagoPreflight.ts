export type AlvoMercadoPago = 'oauth' | 'pix'
export type AmbienteMercadoPago = Readonly<Record<string, string | undefined>>

const presente = (valor: string | undefined) => !!valor?.trim()

function urlHttps(valor: string | undefined): URL | null {
  try {
    const url = new URL(valor ?? '')
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash ? url : null
  } catch {
    return null
  }
}

// Verifica a configuração pretendida sem alterar process.env, acessar o banco
// ou chamar o provedor. Os resultados contêm apenas nomes de variáveis.
export function verificarPreparoMercadoPago(ambiente: AmbienteMercadoPago, alvo: AlvoMercadoPago) {
  const problemas: string[] = []
  const exigir = (nome: string, valida: boolean) => { if (!valida) problemas.push(nome) }
  exigir('NODE_ENV', ambiente.NODE_ENV === 'production')
  exigir('RAILWAY_ENVIRONMENT_NAME', ambiente.RAILWAY_ENVIRONMENT_NAME === 'production')
  exigir('MP_MARKETPLACE_CLIENT_ID', /^\d+$/.test(ambiente.MP_MARKETPLACE_CLIENT_ID ?? ''))
  exigir('MP_MARKETPLACE_CLIENT_SECRET', presente(ambiente.MP_MARKETPLACE_CLIENT_SECRET))
  exigir('MP_MARKETPLACE_ENCRYPTION_KEY', /^[a-fA-F0-9]{64}$/.test(ambiente.MP_MARKETPLACE_ENCRYPTION_KEY ?? ''))

  const api = urlHttps(ambiente.API_PUBLIC_URL)
  const apiValida = !!api && api.pathname === '/'
  exigir('API_PUBLIC_URL', apiValida)
  const callback = urlHttps(ambiente.MP_MARKETPLACE_REDIRECT_URI)
  exigir('MP_MARKETPLACE_REDIRECT_URI', !!callback && apiValida &&
    callback.origin === api?.origin && callback.pathname === '/marketplace/mercado-pago/callback')
  const frontend = urlHttps(ambiente.FRONTEND_URL)
  exigir('FRONTEND_URL', !!frontend)
  const origens = (ambiente.ALLOWED_ORIGINS ?? '').split(',').map(o => o.trim()).filter(Boolean)
  exigir('ALLOWED_ORIGINS', !!frontend && origens.includes(frontend.origin) && !origens.includes('*'))

  if (alvo === 'pix') {
    for (const nome of ['MP_ACCESS_TOKEN', 'MP_WEBHOOK_SECRET', 'MP_MARKETPLACE_PIX_WEBHOOK_SECRET']) {
      exigir(nome, presente(ambiente[nome]))
    }
  }

  const flags: Record<string, string> = {
    MP_MARKETPLACE_OAUTH_ATIVO: 'true',
    MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: 'true',
    MP_MARKETPLACE_MODO_TESTE: 'false',
    MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: 'false',
  }
  if (alvo === 'pix') {
    flags.COBRANCA_ATIVA = 'true'
    flags.MP_MARKETPLACE_PIX_ATIVO = 'true'
  }
  return { problemas, flags }
}
