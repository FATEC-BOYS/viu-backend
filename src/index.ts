import 'dotenv/config'
import './config/env.js'
// Antes das rotas: o SDK precisa estar de pé quando o primeiro erro acontecer.
// Sem SENTRY_DSN este import não faz nada.
import { Sentry, sentryHabilitado } from './observability/sentry.js'

import fastify from 'fastify'
import { fileURLToPath } from 'url'
import { randomUUID } from 'crypto'
import { projetosRoutes } from './routes/projetos.js'
import { usuariosRoutes } from './routes/usuarios.js'
import { artesRoutes } from './routes/artes.js'
import { feedbacksRoutes } from './routes/feedbacks.js'
import { aprovacoesRoutes } from './routes/aprovacoes.js'
import { tarefasRoutes } from './routes/tarefas.js'
import { notificacoesRoutes } from './routes/notificacoes.js'
import { sessoesRoutes } from './routes/sessoes.js'
import { twoFactorRoutes } from './routes/twoFactor.js'
import { securityRoutes } from './routes/security.js'
import { linksRoutes } from './routes/links.js'
import { COOKIE_TOKEN } from './utils/authCookies.js'
import { chavePrivada, chavePorIp } from './utils/authRateKeys.js'
import { authRoutes } from './routes/auth.js'
import { adminRoutes } from './routes/admin.js'
import { planosRoutes } from './routes/planos.js'
import { termosProjetoRoutes } from './routes/termosProjeto.js'
import { termosPlataformaRoutes } from './routes/termosPlataforma.js'
import { contratoProjetoRoutes } from './routes/contratoProjeto.js'
import { assinaturasRoutes } from './routes/assinaturas.js'
import { marketplaceCheckoutTesteRoutes } from './routes/marketplaceCheckoutTeste.js'
import { marketplacePixRoutes } from './routes/marketplacePix.js'
import { mercadoPagoMarketplaceRoutes } from './routes/mercadoPagoMarketplace.js'
import { faturasRoutes } from './routes/faturas.js'
import { pagamentosRoutes } from './routes/pagamentos.js'
import { saquesRoutes } from './routes/saques.js'
import { dadosFiscaisRoutes } from './routes/dadosFiscais.js'
import { aceitesRoutes } from './routes/aceites.js'
import { disputasRoutes } from './routes/disputas.js'
import { equipesRoutes } from './routes/equipes.js'
import { convitesRoutes } from './routes/convites.js'
import { convitesDesignerRoutes } from './routes/convitesDesigner.js'
import { equipeConvitesRoutes } from './routes/equipeConvites.js'
import { arteVersoesRoutes } from './routes/arteVersoes.js'
import { buscaRoutes } from './routes/busca.js'
import { chamadosRoutes } from './routes/chamados.js'
import { assistenteRoutes } from './routes/assistente.js'
import { funilRoutes } from './routes/funil.js'
import { vinculosRoutes } from "./routes/vinculos.js"
import { uploadRoutes } from './routes/upload.js'
import { setupErrorHandler } from './middleware/errorHandlerMiddleware.js'
import { auditLogMiddleware } from './middleware/auditLogMiddleware.js'
import { auditLogService } from './services/auditLogService.js'
import { env, origensPermitidas } from './config/env.js'
import { MAX_UPLOAD_BYTES } from './config/uploadLimits.js'
import { renovarMarketplacePendente } from './services/mercadoPagoMarketplaceService.js'
import { urlSeguraParaLog, diagnosticoOAuthMarketplace } from './utils/oauthLog.js'

const __filename = fileURLToPath(import.meta.url)

// BigInt não serializa para JSON nativamente; converte para Number (seguro até ~9 PB)
;(BigInt.prototype as any).toJSON = function () { return Number(this) }

export async function buildServer() {
  const app = fastify({
    logger: {
      level: process.env.LOG_LEVEL || 'info',
      serializers: {
        req(request) {
          return {
            method: request.method,
            // O callback traz um código OAuth transitório: nunca logue sua query.
            url: urlSeguraParaLog(request.url),
            hostname: request.hostname,
            remoteAddress: request.ip,
            requestId: request.id,
          }
        },
        res(reply) {
          return { statusCode: reply.statusCode }
        },
      },
    },
    // Quantos proxies confiar na cadeia de X-Forwarded-For. Sem isto,
    // `request.ip` atrás do Railway é o IP do proxy, e todo limite por IP
    // passa a valer para o conjunto dos usuários em vez de para cada um.
    // Ver TRUST_PROXY_HOPS em config/env.ts para por que é um número.
    trustProxy: env.TRUST_PROXY_HOPS > 0 ? env.TRUST_PROXY_HOPS : false,
    genReqId: () => randomUUID(),
    requestIdHeader: 'x-request-id',
    requestIdLogLabel: 'requestId',
    bodyLimit: 10 * 1024 * 1024,
    maxParamLength: 500,
  })

  setupErrorHandler(app)

  // Depois do setErrorHandler global: é dele que o Sentry recebe os erros que
  // os controllers deixam subir.
  if (sentryHabilitado) {
    Sentry.setupFastifyErrorHandler(app)
    app.log.info('Sentry habilitado')
  }

  // Antes do CORS e das rotas: `request.cookies` precisa existir quando o
  // authenticate for ler o cookie de sessão.
  await app.register(import('@fastify/cookie'))

  const allowedOrigins = origensPermitidas()

  await app.register(import('@fastify/cors'), {
    origin: (origin, callback) => {
      /*
       * Sem `Origin` não é navegador — é webhook do Mercado Pago, health
       * check, curl. Rejeitar aqui (como era) derrubava os três com 500:
       * confirmado em produção, `GET /` sem Origin respondia 500, e o
       * webhook de pagamento nunca chegava ao handler. CORS é um contrato
       * com navegadores; quem protege escrita autenticada por cookie é a
       * guarda de Origin do authMiddleware, que continua exigindo origem
       * conhecida — sem Origin, escrita por cookie segue recusada lá.
       */
      if (!origin) {
        callback(null, true)
        return
      }
      /*
       * Origem de navegador fora da lista: `false`, sem erro. O plugin
       * responde sem `Access-Control-Allow-Origin` e o navegador bloqueia a
       * leitura — que é o fechamento que o CORS promete. Com erro, a
       * resposta virava 500, indistinguível de falha do servidor.
       */
      callback(null, allowedOrigins.includes(origin))
    },
    credentials: true,
    // PATCH faltava: /equipes/:id/membros/:usuarioId é PATCH e o preflight
    // do navegador recusava a chamada antes de ela existir.
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })

  await app.register(import('@fastify/multipart'), {
    limits: { fileSize: MAX_UPLOAD_BYTES },
  })

  await app.register(import('@fastify/rate-limit'), {
    global: true,
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW,
    /*
     * A cota é de cada sessão, não do endereço de onde ela vem.
     *
     * Sem `keyGenerator`, o padrão é o IP — e aí duas pessoas do mesmo
     * escritório, ou dois celulares atrás do CGNAT da operadora, dividem os
     * mesmos 100. Uma navegando derrubava a outra, sem que nenhuma das duas
     * tivesse feito nada demais.
     *
     * O cookie de sessão é lido sem ser validado, de propósito: este gancho
     * roda em `onRequest`, antes de qualquer autenticação, e validar aqui
     * seria uma consulta ao banco em toda requisição. A consequência é que
     * quem forjar um cookie novo a cada chamada escapa DESTE limite — e tudo
     * bem: o limite global existe para um cliente desgovernado, não para
     * conter abuso. Abuso é barrado pelos limites por rota, que seguem
     * apertados onde importa: login e reset de senha (5/15min), saque
     * (5/hora), comentário por link (20/min, chaveado pelo próprio link).
     *
     * Sem cookie, cai no IP — que é o certo para quem ainda não entrou.
     */
    keyGenerator: (request) => {
      const sessao = (request as any).cookies?.[COOKIE_TOKEN]
      return sessao ? chavePrivada('sessao', sessao) : chavePorIp(request)
    },
    // Quem lê isto é uma pessoa na tela, não quem escreveu o limite: o número
    // de requisições e a janela não dizem a ela o que fazer. O tempo restante,
    // sim — e o `Retry-After` continua no header para o cliente HTTP.
    errorResponseBuilder: (_request, context) => ({
      statusCode: 429,
      error: 'Muitas tentativas',
      // `context.after` é a janela como configurada, em inglês ("15 minutes"):
      // sem traduzir, a frase saía "Espere 15 minutes e tente de novo".
      message: `Muitas tentativas. Espere ${String(context.after)
        .replace(/\bminutes?\b/g, 'minutos')
        .replace(/\bhours?\b/g, 'horas')
        .replace(/\bseconds?\b/g, 'segundos')} e tente de novo.`,
      success: false,
    }),
  })

  await app.register(import('@fastify/helmet'), {
    global: true,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'https:'],
      },
    },
    crossOriginEmbedderPolicy: false,
  })

  // Propagate request ID back to clients for log correlation
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id)
  })

  app.addHook('preHandler', auditLogMiddleware)

  // Persist audit log after each response so we capture the final status code
  app.addHook('onResponse', async (request, reply) => {
    const auditData = (request as any).auditLog
    if (!auditData) return
    try {
      await auditLogService.log({
        ...auditData,
        status: reply.statusCode < 400 ? 'SUCCESS' : 'FAILURE',
      })
    } catch {
      // Never let audit log failure affect the response
    }
  })

  app.get('/', async () => ({
    status: 'ok',
    message: 'VIU Backend API',
    timestamp: new Date().toISOString(),
  }))

  await app.register(funilRoutes)
  await app.register(projetosRoutes)
  await app.register(usuariosRoutes)
  await app.register(artesRoutes)
  await app.register(feedbacksRoutes)
  await app.register(aprovacoesRoutes)
  await app.register(tarefasRoutes)
  await app.register(notificacoesRoutes)
  await app.register(sessoesRoutes)
  await app.register(twoFactorRoutes)
  await app.register(securityRoutes)
  await app.register(linksRoutes)
  await app.register(authRoutes)
  await app.register(adminRoutes)
  await app.register(planosRoutes)
  await app.register(termosProjetoRoutes)
  await app.register(termosPlataformaRoutes)
  await app.register(contratoProjetoRoutes)
  await app.register(assinaturasRoutes)
  await app.register(mercadoPagoMarketplaceRoutes)
  await app.register(marketplaceCheckoutTesteRoutes)
  await app.register(marketplacePixRoutes)
  await app.register(faturasRoutes)
  await app.register(pagamentosRoutes)
  await app.register(saquesRoutes)
  await app.register(dadosFiscaisRoutes)
  await app.register(aceitesRoutes)
  await app.register(disputasRoutes)
  await app.register(chamadosRoutes)
  await app.register(assistenteRoutes)
  await app.register(equipesRoutes)
  await app.register(convitesRoutes)
  await app.register(convitesDesignerRoutes)
  await app.register(equipeConvitesRoutes)
  await app.register(arteVersoesRoutes)
  await app.register(buscaRoutes)
  await app.register(vinculosRoutes)
  await app.register(uploadRoutes)

  return app
}

if (process.argv[1] === __filename) {
  buildServer()
    .then((app) => {
      const port = env.PORT ? Number(env.PORT) : 3001
      const host = env.HOST || '0.0.0.0'
      let timerRenovacao: ReturnType<typeof setInterval> | undefined
      let renovando = false
      const revisarVinculos = async () => {
        if (renovando) return
        renovando = true
        try {
          const resultado = await renovarMarketplacePendente()
          if (typeof resultado === 'object' && resultado.falhas > 0) app.log.warn({ resultado }, 'Renovação OAuth Mercado Pago com falhas')
          else if (resultado !== 'ignorado') app.log.info({ resultado }, 'Renovação OAuth Mercado Pago')
        } catch (erro) {
          app.log.warn(diagnosticoOAuthMarketplace(erro), 'Renovação OAuth Mercado Pago não concluída')
        } finally { renovando = false }
      }
      app.addHook('onClose', async () => { if (timerRenovacao) clearInterval(timerRenovacao) })
      app.listen({ port, host }, (err, address) => {
        if (err) {
          app.log.error(err)
          process.exit(1)
        }
        app.log.info(`Servidor iniciado em ${address}`)
        if (env.MP_MARKETPLACE_OAUTH_ATIVO && (env.MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO ||
            (env.MP_MARKETPLACE_MODO_TESTE && env.MP_MARKETPLACE_TEST_SELLER_ID))) {
          void revisarVinculos()
          timerRenovacao = setInterval(() => { void revisarVinculos() }, 60 * 60 * 1000)
          timerRenovacao.unref()
        }
      })
    })
    .catch(console.error)
}
