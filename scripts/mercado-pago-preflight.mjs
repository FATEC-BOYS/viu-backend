import { pathToFileURL } from 'node:url'

const CALLBACK_PATH = '/marketplace/mercado-pago/callback'

function httpsUrl(value, originOnly = false) {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
    if (originOnly && url.pathname !== '/') return null
    if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost') ||
        url.hostname === '127.0.0.1' || url.hostname === '0.0.0.0' || url.hostname === '[::1]') return null
    return url
  } catch {
    return null
  }
}

// Relatório local e somente leitura. Nunca retorna os valores recebidos.
export function verificarPreparacaoMercadoPago(env) {
  const bloqueios = []
  const pendencias = []
  const configuracao = []
  const registrar = (nome, estado) => configuracao.push({ nome, estado })
  const checar = (nome, valido) => {
    const estado = !env[nome]?.trim() ? 'ausente' : valido(env[nome]) ? 'formato_aceito' : 'formato_invalido'
    registrar(nome, estado)
    if (estado !== 'formato_aceito') pendencias.push(nome)
  }

  if (env.RAILWAY_ENVIRONMENT_NAME !== 'production') bloqueios.push('ambiente_producao_nao_confirmado')
  const flags = [
    ['MP_MARKETPLACE_OAUTH_ATIVO', 'false'],
    ['MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO', 'false'],
    ['MP_MARKETPLACE_MODO_TESTE', 'true'],
  ]
  for (const [nome, padrao] of flags) {
    const valor = env[nome] ?? padrao
    const segura = valor === padrao
    registrar(nome, segura ? 'padrao_seguro' : 'revisar')
    if (!segura) bloqueios.push(nome)
  }

  checar('MP_MARKETPLACE_CLIENT_ID', v => /^\d+$/.test(v))
  checar('MP_MARKETPLACE_CLIENT_SECRET', v => !!v.trim())
  checar('MP_MARKETPLACE_ENCRYPTION_KEY', v => /^[a-fA-F0-9]{64}$/.test(v))
  checar('FRONTEND_URL', v => !!httpsUrl(v, true))
  checar('API_PUBLIC_URL', v => !!httpsUrl(v, true))
  checar('MP_MARKETPLACE_REDIRECT_URI', v => {
    const callback = httpsUrl(v)
    const api = httpsUrl(env.API_PUBLIC_URL, true)
    return !!callback && callback.pathname === CALLBACK_PATH && !!api && callback.origin === api.origin
  })
  checar('ALLOWED_ORIGINS', v => {
    const frontend = httpsUrl(env.FRONTEND_URL, true)
    const origens = v.split(',').map(x => x.trim()).filter(Boolean).map(x => httpsUrl(x, true))
    return !!frontend && origens.length > 0 && origens.every(Boolean) &&
      origens.some(x => x.origin === frontend.origin)
  })

  return {
    situacao: bloqueios.length ? 'bloqueado' : pendencias.length ? 'configuracao_incompleta' : 'configuracao_sem_ativacao',
    bloqueios,
    pendencias,
    configuracao,
    limite: 'A implementação atual de OAuth e checkout é restrita a testes. Este relatório não valida credenciais nem autoriza cobranças reais.',
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const relatorio = verificarPreparacaoMercadoPago(process.env)
  process.stdout.write(JSON.stringify(relatorio, null, 2) + '\n')
  process.exitCode = relatorio.bloqueios.length ? 1 : relatorio.pendencias.length ? 2 : 0
}
