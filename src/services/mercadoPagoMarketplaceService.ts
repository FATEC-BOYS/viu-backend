import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import prisma from '../database/client.js'
import { env } from '../config/env.js'
import { RecusaDeRegra } from '../utils/recusaDeRegra.js'
import { OAuthMarketplaceErro, codigoOAuthSeguro } from '../utils/oauthLog.js'

const OAUTH_URL = 'https://auth.mercadopago.com.br/authorization'
const TOKEN_URL = 'https://api.mercadopago.com/oauth/token'
const ESTADO_TTL_MS = 10 * 60 * 1000
const RENOVAR_ANTES_MS = 7 * 24 * 60 * 60 * 1000
const TRANSACAO_OAUTH = { maxWait: 5000, timeout: 20000 }
const OPAQUE = /^[a-zA-Z0-9_-]{43}$/

function chave(): Buffer {
  if (!/^[a-fA-F0-9]{64}$/.test(env.MP_MARKETPLACE_ENCRYPTION_KEY)) {
    throw new Error('Criptografia do marketplace não configurada')
  }
  return Buffer.from(env.MP_MARKETPLACE_ENCRYPTION_KEY, 'hex')
}

export function cifrarCredencial(valor: string, contexto: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', chave(), iv)
  cipher.setAAD(Buffer.from(contexto, 'utf8'))
  const criptograma = Buffer.concat([cipher.update(valor, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), criptograma.toString('base64url')].join('.')
}

export function decifrarCredencial(valor: string, contexto: string): string {
  const partes = valor.split('.')
  if (partes.length !== 4 || partes[0] !== 'v1') throw new Error('Credencial cifrada inválida')
  const iv = Buffer.from(partes[1]!, 'base64url')
  const tag = Buffer.from(partes[2]!, 'base64url')
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Credencial cifrada inválida')
  const decipher = createDecipheriv('aes-256-gcm', chave(), iv)
  decipher.setAAD(Buffer.from(contexto, 'utf8'))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(Buffer.from(partes[3]!, 'base64url')), decipher.final()]).toString('utf8')
}

function resumo(valor: string) {
  return createHash('sha256').update(valor).digest('base64url')
}

function vendedorPermitido() {
  return env.MP_MARKETPLACE_MODO_TESTE ? env.MP_MARKETPLACE_TEST_SELLER_ID : env.MP_MARKETPLACE_VENDEDOR_PILOTO
}

function oauthDisponivel() {
  if (!env.MP_MARKETPLACE_OAUTH_ATIVO) return false
  if (env.MP_MARKETPLACE_MODO_TESTE) return !env.MP_MARKETPLACE_OAUTH_PRODUCAO
  return process.env.RAILWAY_ENVIRONMENT_NAME === 'production' &&
    env.MP_MARKETPLACE_OAUTH_PRODUCAO && !!vendedorPermitido() &&
    !env.MP_MARKETPLACE_TEST_SELLER_ID && !env.MP_MARKETPLACE_TEST_BUYER_ID &&
    !env.MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO
}

function contextoOAuth() {
  return env.MP_MARKETPLACE_MODO_TESTE ? '' : 'live:' + env.MP_MARKETPLACE_CLIENT_ID + ':'
}

function exigirConfiguracao() {
  if (!oauthDisponivel()) {
    throw new RecusaDeRegra('A conexão com Mercado Pago ainda não está disponível.')
  }
}

async function bloquearDesignerAtivo(tx: Prisma.TransactionClient, usuarioId: string) {
  // Serializa a alteração do vínculo com a exclusão da própria conta.
  const usuarios = await tx.$queryRaw<Array<{ ativo: boolean; tipo: string }>>`
    SELECT "ativo", "tipo" FROM "usuarios" WHERE "id" = ${usuarioId} FOR UPDATE
  `
  if (usuarios[0]?.ativo !== true || usuarios[0].tipo !== 'DESIGNER') {
    throw new RecusaDeRegra('Somente designers ativos podem conectar uma conta.')
  }
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  user_id: z.union([z.number().int().positive().safe(), z.string().regex(/^\d+$/)]).transform(String),
  expires_in: z.number().int().positive().max(366 * 24 * 60 * 60),
  scope: z.string(),
  token_type: z.string(),
  // O provedor pode omitir ou serializar live_mode de forma diferente em teste.
  // A validação de ambiente abaixo exige evidência independente (ID fictício permitido).
  live_mode: z.unknown().optional(),
})

async function trocarCodigo(code: string, verifier: string) {
  return solicitarToken({ grant_type: 'authorization_code', code, code_verifier: verifier,
    redirect_uri: env.MP_MARKETPLACE_REDIRECT_URI })
}

async function solicitarToken(grant: Record<string, string>) {
  const parametros = {
    ...grant,
    client_id: env.MP_MARKETPLACE_CLIENT_ID,
    client_secret: env.MP_MARKETPLACE_CLIENT_SECRET,
    ...(env.MP_MARKETPLACE_MODO_TESTE ? { test_token: 'true' } : {}),
  }
  let response: Response
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(parametros),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw new OAuthMarketplaceErro('provedor_indisponivel', 'OAuth Mercado Pago indisponível.')
  }
  // Nunca propague o corpo de erro do provedor: pode conter credenciais.
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null)
    throw new OAuthMarketplaceErro('provedor_recusou', `OAuth Mercado Pago recusado (HTTP ${response.status})`, {
      httpStatus: response.status, codigoProvedor: codigoOAuthSeguro(payload),
    })
  }
  let payload: unknown
  try { payload = await response.json() } catch {
    throw new OAuthMarketplaceErro('resposta_json_invalida', 'Resposta OAuth Mercado Pago inválida')
  }
  const resultado = tokenSchema.safeParse(payload)
  if (!resultado.success) {
    const camposConhecidos = new Set(Object.keys(tokenSchema.shape))
    const camposInvalidos = [...new Set(resultado.error.issues
      .map(issue => issue.path[0])
      .filter((campo): campo is string => typeof campo === 'string' && camposConhecidos.has(campo)))]
    throw new OAuthMarketplaceErro('resposta_campos_invalidos', 'Resposta OAuth Mercado Pago inválida', { camposInvalidos })
  }
  const token = resultado.data
  const escopos = new Set(token.scope.split(/[\s,]+/))
  const modo = token.live_mode
  if (!env.MP_MARKETPLACE_MODO_TESTE) {
    if (modo !== true || token.user_id !== vendedorPermitido()) {
      throw new OAuthMarketplaceErro('modo_teste_indeterminado', 'Ambiente ou vendedor incompatível.')
    }
  } else {
    // Nunca aceite indicação explícita de ambiente real.
    if (modo === true || modo === 'true' || modo === 1 || modo === '1') {
      throw new OAuthMarketplaceErro('token_real_recusado', 'OAuth Mercado Pago sem escopo ou ambiente compatível')
    }
    // Quando configurado, o ID é uma allowlist estrita inclusive com live_mode=false.
    const vendedorTeste = vendedorPermitido()
    if (vendedorTeste && token.user_id !== vendedorTeste) {
      throw new OAuthMarketplaceErro('vendedor_teste_nao_autorizado', 'A conta Mercado Pago não é a vendedora de teste autorizada.')
    }
    const vendedorTesteConfirmado = !!vendedorTeste && token.user_id === vendedorTeste
    const modoCompat = modo === undefined || modo === null || modo === 'false' || modo === 0 || modo === '0'
    if (modo !== false && !(vendedorTesteConfirmado && modoCompat)) {
      const tipoModo = modo === undefined ? 'ausente' : modo === null ? 'nulo'
        : typeof modo === 'boolean' ? 'booleano' : typeof modo === 'string' ? 'texto'
          : typeof modo === 'number' ? 'numero' : 'outro'
      throw new OAuthMarketplaceErro('modo_teste_indeterminado', 'OAuth Mercado Pago sem escopo ou ambiente compatível', { tipoModo })
    }
  }
  if (token.token_type.toLowerCase() !== 'bearer') {
    throw new OAuthMarketplaceErro('token_tipo_invalido', 'OAuth Mercado Pago sem escopo ou ambiente compatível')
  }
  const permissoes = {
    write: escopos.has('write'),
    offlineAccess: escopos.has('offline_access'),
    readOuPayments: escopos.has('read') || escopos.has('payments'),
  }
  if (!Object.values(permissoes).every(Boolean)) {
    throw new OAuthMarketplaceErro('escopo_insuficiente', 'OAuth Mercado Pago sem escopo ou ambiente compatível', { permissoes })
  }
  return token
}

export async function statusMarketplace(usuarioId: string) {
  if (!oauthDisponivel()) return { disponivel: false, conectado: false }
  const vinculo = await prisma.mercadoPagoVinculo.findUnique({
    where: { usuarioId },
    select: { expiraEm: true, modoTeste: true, mpUserId: true },
  })
  return {
    disponivel: true,
    conectado: !!vinculo && (!vendedorPermitido() || vinculo.mpUserId === vendedorPermitido()) && vinculo.modoTeste === env.MP_MARKETPLACE_MODO_TESTE && vinculo.expiraEm > new Date(),
    expiraEm: vinculo?.expiraEm ?? null,
    modoTeste: env.MP_MARKETPLACE_MODO_TESTE,
  }
}

export async function iniciarMarketplace(usuarioId: string) {
  exigirConfiguracao()
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const dados = {
    stateHash: resumo(state),
    verificadorCifrado: cifrarCredencial(verifier, `${contextoOAuth()}oauth:${usuarioId}:${resumo(state)}`),
    expiraEm: new Date(Date.now() + ESTADO_TTL_MS),
  }
  await prisma.$transaction(async tx => {
    await bloquearDesignerAtivo(tx, usuarioId)
    await tx.mercadoPagoOAuthEstado.upsert({
      where: { usuarioId },
      create: { usuarioId, ...dados },
      update: dados,
    })
  })
  const url = new URL(OAUTH_URL)
  url.search = new URLSearchParams({
    client_id: env.MP_MARKETPLACE_CLIENT_ID,
    response_type: 'code',
    platform_id: 'mp',
    redirect_uri: env.MP_MARKETPLACE_REDIRECT_URI,
    state,
    code_challenge: resumo(verifier),
    code_challenge_method: 'S256',
  }).toString()
  return { url: url.toString() }
}

export async function concluirMarketplace(usuarioId: string, state: string, code: string | null) {
  exigirConfiguracao()
  if (!OPAQUE.test(state)) throw new OAuthMarketplaceErro('state_formato_invalido', 'Autorização expirada ou inválida.')
  const stateHash = resumo(state)
  try {
    // O mesmo lock protege o callback, a renovação e a desvinculação.
    // Nunca grave um vínculo depois de uma desvinculação concorrente.
    const resultado = await prisma.$transaction(async tx => {
      await bloquearDesignerAtivo(tx, usuarioId)
      const estado = await tx.mercadoPagoOAuthEstado.findUnique({ where: { stateHash } })
      if (!estado) throw new OAuthMarketplaceErro('state_inexistente', 'Autorização expirada ou inválida.')
      if (estado.usuarioId !== usuarioId) throw new OAuthMarketplaceErro('state_outro_usuario', 'Autorização expirada ou inválida.')
      if (estado.expiraEm <= new Date()) throw new OAuthMarketplaceErro('state_expirado', 'Autorização expirada ou inválida.')
      const { count } = await tx.mercadoPagoOAuthEstado.deleteMany({
        where: { usuarioId, stateHash, expiraEm: { gt: new Date() } },
      })
      if (count !== 1) throw new OAuthMarketplaceErro('state_reutilizado', 'Autorização já utilizada.')
      if (!code) return { status: 'cancelado' as const }
      let token: z.infer<typeof tokenSchema>
      try {
        if (code.length > 1024) throw new OAuthMarketplaceErro('codigo_invalido', 'Autorização inválida.')
        let verifier: string
        try { verifier = decifrarCredencial(estado.verificadorCifrado, `${contextoOAuth()}oauth:${usuarioId}:${stateHash}`) } catch {
          throw new OAuthMarketplaceErro('verificador_invalido', 'Autorização inválida.')
        }
        token = await trocarCodigo(code, verifier)
      } catch (erro) {
        // Confirma o consumo do state mesmo quando o provedor rejeita o código.
        return { erro }
      }
      const dados = dadosVinculo(usuarioId, token)
      const atual = await tx.mercadoPagoVinculo.findUnique({ where: { usuarioId } })
      if (atual && (atual.mpUserId !== dados.mpUserId || atual.modoTeste !== dados.modoTeste)) {
        return { erro: new OAuthMarketplaceErro('vendedor_ja_vinculado', 'Esta conta já está vinculada a outro vendedor ou ambiente.') }
      }
      if (atual) await tx.mercadoPagoVinculo.update({ where: { usuarioId }, data: dados })
      else await tx.mercadoPagoVinculo.create({ data: { usuarioId, ...dados } })
      return { status: 'conectado' as const }
    }, TRANSACAO_OAUTH)
    if (resultado.status) return resultado.status
    throw resultado.erro
  } catch (erro) {
    if ((erro as { code?: string })?.code === 'P2002') {
      throw new OAuthMarketplaceErro('vendedor_ja_vinculado', 'Esta conta Mercado Pago já está vinculada.')
    }
    if (erro instanceof OAuthMarketplaceErro || erro instanceof RecusaDeRegra) throw erro
    throw new OAuthMarketplaceErro('persistencia_falhou', 'Não foi possível salvar o vínculo.')
  }
}

function dadosVinculo(usuarioId: string, token: z.infer<typeof tokenSchema>) {
  return {
    mpUserId: token.user_id,
    accessTokenCifrado: cifrarCredencial(token.access_token, `${contextoOAuth()}access:${usuarioId}:${token.user_id}`),
    refreshTokenCifrado: cifrarCredencial(token.refresh_token, `${contextoOAuth()}refresh:${usuarioId}:${token.user_id}`),
    escopo: token.scope,
    modoTeste: env.MP_MARKETPLACE_MODO_TESTE,
    expiraEm: new Date(Date.now() + token.expires_in * 1000),
  }
}

// Somente a conta explicitamente permitida participa do job.
// Consulta novamente após adquirir o lock: não reutilize um refresh_token rotativo.
export async function renovarMarketplaceSeNecessario(usuarioId: string) {
  exigirConfiguracao()
  const permitido = vendedorPermitido()
  if (!permitido) return 'ignorado' as const
  return prisma.$transaction(async tx => {
    await bloquearDesignerAtivo(tx, usuarioId)
    const vinculo = await tx.mercadoPagoVinculo.findUnique({ where: { usuarioId } })
    if (!vinculo || vinculo.modoTeste !== env.MP_MARKETPLACE_MODO_TESTE || vinculo.mpUserId !== permitido ||
        vinculo.expiraEm.getTime() > Date.now() + RENOVAR_ANTES_MS) return 'ignorado' as const
    let token: z.infer<typeof tokenSchema>
    try {
      const refresh = decifrarCredencial(vinculo.refreshTokenCifrado, `${contextoOAuth()}refresh:${usuarioId}:${vinculo.mpUserId}`)
      token = await solicitarToken({ grant_type: 'refresh_token', refresh_token: refresh })
    } catch (erro) {
      if (erro instanceof OAuthMarketplaceErro && erro.motivo === 'provedor_recusou' &&
          erro.detalhes.httpStatus === 400 && erro.detalhes.codigoProvedor === 'invalid_grant') {
        // A autorização não pode mais ser renovada: remova as credenciais e peça reconexão.
        await tx.mercadoPagoVinculo.deleteMany({ where: { usuarioId, modoTeste: env.MP_MARKETPLACE_MODO_TESTE } })
        return 'reconectar' as const
      }
      // Falha transitória: preserve o vínculo para nova tentativa. Nunca logue o objeto bruto.
      throw erro
    }
    if (token.user_id !== vinculo.mpUserId) throw new OAuthMarketplaceErro('vendedor_teste_nao_autorizado', 'Vendedor incompatível.')
    await tx.mercadoPagoVinculo.update({ where: { usuarioId }, data: dadosVinculo(usuarioId, token) })
    return 'renovado' as const
  }, TRANSACAO_OAUTH)
}

export async function renovarMarketplacePendente() {
  if (!oauthDisponivel() || !vendedorPermitido()) return 'ignorado' as const
  // mpUserId é único: o piloto só pode ter um vendedor elegível.
  const pendente = await prisma.mercadoPagoVinculo.findFirst({
    where: { modoTeste: env.MP_MARKETPLACE_MODO_TESTE, mpUserId: vendedorPermitido(), expiraEm: { lte: new Date(Date.now() + RENOVAR_ANTES_MS) } },
    select: { usuarioId: true },
  })
  return pendente ? renovarMarketplaceSeNecessario(pendente.usuarioId) : 'ignorado' as const
}

export async function desvincularMarketplace(usuarioId: string) {
  exigirConfiguracao()
  return prisma.$transaction(async tx => {
    await bloquearDesignerAtivo(tx, usuarioId)
    // Apague o state pendente primeiro para impedir callbacks posteriores.
    // Não envie tokens ao navegador nem prometa revogação remota: esta operação é local.
    await tx.mercadoPagoOAuthEstado.deleteMany({ where: { usuarioId } })
    await tx.mercadoPagoVinculo.deleteMany({ where: { usuarioId, modoTeste: env.MP_MARKETPLACE_MODO_TESTE } })
    return { disponivel: true, conectado: false, expiraEm: null, modoTeste: env.MP_MARKETPLACE_MODO_TESTE }
  })
}
