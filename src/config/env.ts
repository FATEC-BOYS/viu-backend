import { z } from 'zod'

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  FINANCEIRO_APENAS_ADMIN: z.enum(['true', 'false']).default('true').transform(v => v === 'true'),
  PORT: z.string().default('3001'),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL é obrigatória'),
  JWT_SECRET: z
    .string()
    .min(32, 'JWT_SECRET deve ter no mínimo 32 caracteres'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:3000,http://localhost:5173'),
  // Rate limit global. Default preserva o comportamento anterior (hardcoded);
  // existe para dar folga em dev/testes e para ajustar em produção sem deploy.
  /*
   * Teto do limite global, por sessão (ver `keyGenerator` em index.ts).
   *
   * Era 100, e dava para estourar NAVEGANDO: medido no app, uma caminhada de
   * nove telas custava 48 requisições, com a mais pesada em 11. Quem revisava
   * trabalho por meia hora levava "espere 15 minutos" na cara — foi relatado
   * por quem usa.
   *
   * 600 é folga sobre esse número medido, não um chute redondo: dá mais de
   * cinquenta telas no pior caso por janela. Continua sendo um freio para
   * cliente desgovernado, que é o que o limite global faz; abuso de verdade é
   * barrado pelos limites por rota (login, reset, saque, comentário por link),
   * que não mudaram.
   */
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(600),
  RATE_LIMIT_WINDOW: z.string().default('15 minutes'),
  /**
   * Quantos proxies existem na frente da API.
   *
   * Todo limite por IP depende de `request.ip` ser o IP de quem chamou. Atrás
   * de um proxy (Railway, Fly, um Nginx), sem isto o `request.ip` é o do
   * proxy — e aí o beta inteiro divide o mesmo balde: o sexto cadastro do dia
   * seria recusado mesmo vindo de outra pessoa.
   *
   * O número importa. `true` mandaria confiar em toda a cadeia de
   * X-Forwarded-For, que o cliente pode forjar para trocar de identidade a
   * cada requisição e nunca bater no limite. Com a contagem de saltos, o
   * endereço lido é o que o proxy de fora escreveu. Railway: 1. Local: 0.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  /**
   * Cadastro público. A hora conta tentativas (em memória, barato) e o dia
   * conta contas efetivamente criadas (no banco, sobrevive a deploy).
   */
  REGISTRO_MAX_HORA: z.coerce.number().int().positive().default(5),
  REGISTRO_MAX_DIA: z.coerce.number().int().positive().default(15),
  /** Clientes que um designer cria por hora pelo wizard (chave: o usuário). */
  CLIENTES_MAX_HORA: z.coerce.number().int().positive().default(20),
  /** Tentativas de login por IP a cada 15 minutos. */
  LOGIN_MAX_15MIN: z.coerce.number().int().positive().default(10),
  /** Cloudflare Turnstile no cadastro. Desligado, o registro segue sem widget. */
  CAPTCHA_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  CAPTCHA_AUTH_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  /**
   * Bloqueia escrita (projeto, arte, versão, link) de quem não confirmou o
   * e-mail. Fica desligado por padrão de propósito: com o bloqueio ligado
   * antes de o Resend estar entregando de verdade, ninguém consegue começar a
   * usar o produto e a causa não aparece em lugar nenhum da tela. Ligue depois
   * de confirmar, com um cadastro real, que o e-mail chega.
   */
  EXIGIR_EMAIL_VERIFICADO: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * Impede gerar fatura sem contrato vigente aceito pelas duas partes.
   *
   * Desligado por padrão, e pelo mesmo motivo do `EXIGIR_EMAIL_VERIFICADO`:
   * ligado antes de os projetos existentes terem contrato, ninguém consegue
   * cobrar e a causa não aparece em lugar nenhum. Com ele desligado o backend
   * cria a fatura e devolve `avisoContrato` junto, que é o que a tela mostra —
   * informar primeiro, bloquear quando a base estiver pronta.
   *
   * `z.enum` e não `z.coerce.boolean()`: aquele transformaria a string "false"
   * em `true`, e o flag nasceria ligado justamente onde se quer ele desligado.
   */
  EXIGIR_CONTRATO_PROJETO: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /*
   * `BETA_MAX_PROJETOS` e `BETA_MAX_ARTES` saíram daqui.
   *
   * Eram o teto de quem não tem assinatura, e existiam porque `requirePlanLimit`
   * não sabia o que fazer sem uma. O teto agora vem do plano Gratuito, como a
   * taxa da fatura já vinha: uma leitura só (`assinaturaVigente`) para a mesma
   * pergunta. Manter as variáveis seria deixar dois botões no Railway que não
   * mexem em nada — e um deles com o nome de quem manda.
   *
   * Quem quiser mudar o limite do beta mexe no plano Gratuito em
   * /admin/planos, que é onde a tela sempre disse que se mexe.
   */
  /*
   * Por quantas horas o QR do PIX vale.
   *
   * Uma declaração só. Estava escrita três vezes dentro de `faturaService`
   * como `Date.now() + 24 * 60 * 60 * 1000` — uma ia para o gateway, duas
   * viravam a resposta da API, e nada garantia que continuassem concordando.
   */
  PIX_EXPIRACAO_HORAS: z.coerce.number().int().positive().default(24),
  FRONTEND_URL: z.string().default('http://localhost:3000'),
  /**
   * URL pública da própria API (ex.: https://api.viu.sansadigital.com.br).
   * Opcional, mas é o que permite conferir na subida se app e API são
   * cross-site — sem saber o próprio domínio, o servidor não tem como
   * perceber que `COOKIE_SAMESITE=lax` vai fazer o navegador descartar o
   * cookie de sessão em silêncio (login "funciona" e a sessão cai no
   * /auth/me seguinte).
   */
  API_PUBLIC_URL: z.string().url().optional(),
  // Cookies de sessão. 'lax' vale quando app e API compartilham o site
  // registrável (viu.app / api.viu.app, ou localhost:3000 / localhost:3001) e
  // já protege contra CSRF. Domínios diferentes exigem 'none' + HTTPS, e aí a
  // proteção passa a ser a guarda de origem em authMiddleware.
  /*
   * Sem default de propósito: "não configurado" precisa ser distinguível de
   * "configurado como lax". Quando a variável está ausente em produção com
   * origem https, o efetivo derivado é 'none' (ver validateEnv) — o padrão
   * antigo, 'lax', é exatamente o que quebra o login quando app e API estão
   * em domínios registráveis diferentes, e quebra em silêncio.
   */
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).optional(),
  // Opcional: define o domínio do cookie para compartilhá-lo entre subdomínios.
  COOKIE_DOMAIN: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  /**
   * Liga o chat de ajuda (Winkie e Abigail).
   *
   * Sozinha não basta: sem chave e sem modelo o chat continua desligado, e a
   * Ajuda abre chamado direto. Não derruba a subida de propósito — chat de
   * ajuda mal configurado não é motivo para tirar o VIU do ar.
   */
  ASSISTENTE_ATIVO: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  OPENAI_ASSISTENTE_MODEL: z.string().trim().default(''),
  // Tetos de custo: por pessoa, e do VIU inteiro.
  ASSISTENTE_MAX_POR_HORA: z.coerce.number().int().positive().default(20),
  ASSISTENTE_MAX_DIA_TOTAL: z.coerce.number().int().positive().default(500),
  RESEND_API_KEY: z.string().optional(),
  // Sem DSN o SDK não sobe — error tracking é opt-in por ambiente.
  SENTRY_DSN: z.string().optional(),
  EMAIL_FROM: z.string().default('VIU <noreply@viu.app>'),
  /**
   * Caixa da ADM que recebe "Novo cadastro no VIU ♡" a cada conta criada.
   *
   * Opcional de propósito: sem a variável a feature fica desligada e o
   * cadastro segue igual. String vazia conta como ausente — é o que um
   * `.env` copiado do exemplo produz, e derrubar o boot por isso seria
   * punir quem só ainda não ligou o aviso. Valor preenchido precisa ser
   * e-mail válido, senão o aviso iria para o nada em silêncio.
   * Depende do Resend entregando (RESEND_API_KEY + domínio verificado).
   */
  ADMIN_NOTIFICATION_EMAIL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().email().optional(),
  ),
  // Cloudflare R2
  R2_ENDPOINT: z.string().min(1, 'R2_ENDPOINT é obrigatório'),
  R2_ACCESS_KEY_ID: z.string().min(1, 'R2_ACCESS_KEY_ID é obrigatório'),
  R2_SECRET_ACCESS_KEY: z.string().min(1, 'R2_SECRET_ACCESS_KEY é obrigatório'),
  R2_BUCKET: z.string().default('viu'),
  /**
   * Liga a cobrança (faturas por PIX e assinaturas).
   *
   * Antes as credenciais do MercadoPago eram exigidas por "estar em produção",
   * o que obrigava quem não cobra nada a abrir conta em gateway de pagamento só
   * para o servidor iniciar. A pergunta certa não é onde o servidor roda, e sim
   * se ele vai processar dinheiro.
   */
  COBRANCA_ATIVA: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  MP_ACCESS_TOKEN: z.string().default(''),
  MP_WEBHOOK_SECRET: z.string().default(''),
  // Vínculo de vendedores é separado da cobrança própria do VIU.
  MP_MARKETPLACE_OAUTH_ATIVO: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  MP_MARKETPLACE_PIX_ATIVO: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  MP_MARKETPLACE_PIX_WEBHOOK_SECRET: z.string().default(''),
  MP_MARKETPLACE_MODO_TESTE: z.enum(['true', 'false']).default('true').transform(v => v === 'true'),
  // User ID de vendedor fictício confirmado no painel. Obrigatório para compatibilidade quando live_mode não é booleano.
  MP_MARKETPLACE_TEST_SELLER_ID: z.string().regex(/^\d*$/).default(''),
  MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  MP_MARKETPLACE_TEST_BUYER_ID: z.string().regex(/^\d*$/).default(''),
  MP_MARKETPLACE_CHECKOUT_WEBHOOK_SECRET: z.string().default(''),
  MP_MARKETPLACE_CHECKOUT_FRONTEND_URL: z.string().default(''),
  MP_MARKETPLACE_CLIENT_ID: z.string().default(''),
  MP_MARKETPLACE_CLIENT_SECRET: z.string().default(''),
  MP_MARKETPLACE_REDIRECT_URI: z.string().default(''),
  MP_MARKETPLACE_ENCRYPTION_KEY: z.string().default(''),
}).superRefine((data, ctx) => {
  // Vale em qualquer ambiente: com a flag ligada e sem segredo, o serviço não
  // tem como validar token nenhum. Ou o registro passaria a recusar todo mundo,
  // ou (pior) passaria a aceitar qualquer token — e o time acharia que está
  // protegido. Falhar no boot é o único desfecho honesto.
  if ((data.CAPTCHA_ENABLED || data.CAPTCHA_AUTH_ENABLED) && !data.TURNSTILE_SECRET_KEY?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['TURNSTILE_SECRET_KEY'],
      message: 'obrigatório quando CAPTCHA_ENABLED=true',
    })
  }

  // Cobrança ligada exige a configuração completa, em qualquer ambiente: sem
  // token não há como criar cobrança, e sem segredo não há como distinguir uma
  // confirmação de pagamento verdadeira de uma forjada.
  if (data.COBRANCA_ATIVA) {
    if (!data.MP_ACCESS_TOKEN) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_ACCESS_TOKEN'], message: 'MP_ACCESS_TOKEN é obrigatório com COBRANCA_ATIVA=true' })
    }
    if (!data.MP_WEBHOOK_SECRET) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_WEBHOOK_SECRET'], message: 'MP_WEBHOOK_SECRET é obrigatório com COBRANCA_ATIVA=true' })
    }
  }

  if (data.MP_MARKETPLACE_PIX_ATIVO) {
    let apiValida = false
    try {
      const api = new URL(data.API_PUBLIC_URL ?? '')
      apiValida = api.protocol === 'https:' && !api.username && !api.password &&
        !api.search && !api.hash && api.pathname === '/'
    } catch { /* configuração incompleta */ }
    if (!data.COBRANCA_ATIVA || !data.MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO ||
        !data.MP_MARKETPLACE_PIX_WEBHOOK_SECRET.trim() || !apiValida) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_MARKETPLACE_PIX_ATIVO'],
        message: 'Pix marketplace exige cobrança, OAuth de produção, segredo de webhook e API_PUBLIC_URL HTTPS.' })
    }
  }
  if (data.MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO && (!data.MP_MARKETPLACE_OAUTH_ATIVO ||
      data.MP_MARKETPLACE_MODO_TESTE || data.MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO ||
      data.NODE_ENV !== 'production' || process.env.RAILWAY_ENVIRONMENT_NAME !== 'production')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO'],
      message: 'OAuth de produção exige ambiente Railway production, modo de teste desligado e OAuth ativo.' })
  }

  if (data.MP_MARKETPLACE_OAUTH_ATIVO) {
    if (!data.MP_MARKETPLACE_MODO_TESTE && !data.MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_MARKETPLACE_MODO_TESTE'], message: 'O vínculo real exige a flag explícita de produção.' })
    }
    if (!/^\d+$/.test(data.MP_MARKETPLACE_CLIENT_ID)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_MARKETPLACE_CLIENT_ID'], message: 'Informe o Client ID numérico do marketplace.' })
    }
    if (!data.MP_MARKETPLACE_CLIENT_SECRET.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_MARKETPLACE_CLIENT_SECRET'], message: 'Client Secret do marketplace obrigatório.' })
    }
    if (!/^[a-fA-F0-9]{64}$/.test(data.MP_MARKETPLACE_ENCRYPTION_KEY)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_MARKETPLACE_ENCRYPTION_KEY'], message: 'Chave de criptografia deve conter 32 bytes em hexadecimal.' })
    }
    try {
      const callback = new URL(data.MP_MARKETPLACE_REDIRECT_URI)
      const frontend = new URL(data.FRONTEND_URL)
      if (data.MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO) {
        const api = new URL(data.API_PUBLIC_URL ?? '')
        const origens = data.ALLOWED_ORIGINS.split(',').map(o => o.trim())
        if (api.protocol !== 'https:' || api.username || api.password || api.search || api.hash ||
            api.pathname !== '/' || callback.origin !== api.origin || !origens.includes(frontend.origin)) {
          throw new Error('URLs de produção inválidas')
        }
      }
      if (callback.pathname !== '/marketplace/mercado-pago/callback' || callback.search || callback.hash ||
        callback.username || callback.password || frontend.username || frontend.password ||
        !['http:', 'https:'].includes(callback.protocol) || !['http:', 'https:'].includes(frontend.protocol) ||
        (data.NODE_ENV === 'production' && (callback.protocol !== 'https:' || frontend.protocol !== 'https:'))) {
        throw new Error('Redirect inválido')
      }
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MP_MARKETPLACE_REDIRECT_URI'], message: 'Use URL estática do callback e frontend válido (HTTPS em produção).' })
    }
  }

  if (data.NODE_ENV !== 'production') return

  const origens = data.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)

  // authMiddleware compara a origem por igualdade contra esta lista, então '*'
  // não abre nada — bloqueia tudo. Quem escreveu '*' acreditou no contrário, e
  // o deploy sobe com uma falsa sensação de configuração. Falhar aqui é mais
  // barato do que descobrir em produção.
  if (origens.includes('*')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ALLOWED_ORIGINS'],
      message: 'curinga "*" não é suportado — liste as origens explicitamente',
    })
  }

  // Com SameSite=none o navegador manda o cookie mesmo em requisição partida de
  // outro site: a proteção contra CSRF que o 'lax' dava desaparece e sobra só a
  // guarda de origem. Nesse modo a lista precisa estar de fato configurada —
  // uma origem http ou localhost aqui é ALLOWED_ORIGINS esquecido no default.
  /*
   * App e API cross-site com SameSite explícito diferente de 'none': o
   * navegador não envia o cookie nas fetch do app e o login cai sem erro
   * visível. Só dá para afirmar cross-site conhecendo o domínio da API
   * (API_PUBLIC_URL); sem ele, a derivação do validateEnv cobre o caso da
   * variável ausente, e o explícito continua sendo decisão de quem opera.
   */
  if (data.API_PUBLIC_URL && data.COOKIE_SAMESITE && data.COOKIE_SAMESITE !== 'none') {
    const siteApi = siteRegistravel(data.API_PUBLIC_URL)
    const crossSite = origens.filter((o) => {
      const site = siteRegistravel(o)
      return site !== null && siteApi !== null && site !== siteApi
    })
    if (crossSite.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SAMESITE'],
        message:
          `app (${crossSite.join(', ')}) e API (${data.API_PUBLIC_URL}) são cross-site: ` +
          `com COOKIE_SAMESITE=${data.COOKIE_SAMESITE} o navegador não envia o cookie de sessão ` +
          `e o login cai. Use COOKIE_SAMESITE=none ou publique a API num subdomínio do mesmo site.`,
      })
    }
  }

  if (data.COOKIE_SAMESITE === 'none') {
    const suspeitas = origens.filter(
      (o) => o.startsWith('http://') || /(^|\/\/)(localhost|127\.0\.0\.1)(:|$)/.test(o),
    )
    if (suspeitas.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALLOWED_ORIGINS'],
        message:
          `com COOKIE_SAMESITE=none a checagem de origem é a única defesa contra CSRF; ` +
          `use origens https explícitas (recebido: ${suspeitas.join(', ')})`,
      })
    }
  }
})

/**
 * Sufixos públicos onde cada subdomínio é um site próprio para o navegador.
 * `up.railway.app` e `vercel.app` são o caso real deste deploy: front em
 * viu.sansadigital.com.br e API em *.up.railway.app são cross-site, embora
 * os dois sejam "https com subdomínio".
 */
const SUFIXOS_PUBLICOS = ['up.railway.app', 'vercel.app', 'netlify.app', 'fly.dev', 'onrender.com']

/** Domínio registrável aproximado de uma URL/origem; null se não parsear. */
export function siteRegistravel(urlOuOrigem: string): string | null {
  let host: string
  try {
    host = new URL(urlOuOrigem).hostname.toLowerCase()
  } catch {
    return null
  }
  if (host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host
  for (const sufixo of SUFIXOS_PUBLICOS) {
    if (host === sufixo) return host
    if (host.endsWith(`.${sufixo}`)) {
      const rotulo = host.slice(0, -(sufixo.length + 1)).split('.').pop()
      return `${rotulo}.${sufixo}`
    }
  }
  const partes = host.split('.')
  // ccTLD com segundo nível (com.br, net.br...): o registrável tem 3 rótulos.
  if (partes.length >= 3 && partes[partes.length - 1]!.length === 2 && partes[partes.length - 2]!.length <= 3) {
    return partes.slice(-3).join('.')
  }
  return partes.slice(-2).join('.')
}

/**
 * Origens permitidas já normalizadas: trim, sem barra final, sem vazias.
 * `ALLOWED_ORIGINS=https://app.exemplo.com, https://www.exemplo.com` (com
 * espaço depois da vírgula, como qualquer pessoa escreve) fazia a segunda
 * origem nunca casar — CORS e guarda de CSRF comparavam com o espaço junto.
 */
export function origensPermitidas(): string[] {
  return env.ALLOWED_ORIGINS.split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean)
}

export type Env = Omit<z.infer<typeof envSchema>, 'COOKIE_SAMESITE'> & {
  /** Efetivo: o configurado, ou o derivado em validateEnv. */
  COOKIE_SAMESITE: 'lax' | 'strict' | 'none'
  /** Falso quando COOKIE_SAMESITE veio da derivação, não da configuração. */
  COOKIE_SAMESITE_CONFIGURADO: boolean
}

export function validateEnv(): Env {
  try {
    const parsed = envSchema.parse(process.env)
    /*
     * Derivação do SameSite quando ninguém configurou.
     *
     * Em produção com origem https, 'none' é a escolha que não quebra o
     * login: se app e API forem cross-site (o deploy atual), 'lax' descarta
     * o cookie em silêncio; se forem same-site, 'none' + Secure continua
     * funcionando e a guarda de Origin do authMiddleware segue valendo —
     * perde-se a proteção extra do SameSite, não a defesa contra CSRF.
     * Quem quer 'lax' em produção same-site configura explicitamente.
     * Fora de produção (localhost) 'lax' é o certo e 'none' exigiria Secure.
     */
    const origens = parsed.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    const temOrigemHttps = origens.some(
      (o) => o.startsWith('https://') && !/(^|\/\/)(localhost|127\.0\.0\.1)(:|$)/.test(o),
    )
    const derivado =
      parsed.NODE_ENV === 'production' && temOrigemHttps ? 'none' : 'lax'
    return {
      ...parsed,
      COOKIE_SAMESITE: parsed.COOKIE_SAMESITE ?? derivado,
      COOKIE_SAMESITE_CONFIGURADO: parsed.COOKIE_SAMESITE !== undefined,
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      console.error('❌ Variáveis de ambiente inválidas:')
      error.errors.forEach((err) => {
        console.error(`  - ${err.path.join('.')}: ${err.message}`)
      })
    }
    throw new Error('Validação de variáveis de ambiente falhou')
  }
}

export const env = validateEnv()

export function getJWTSecret(): string {
  return env.JWT_SECRET
}
