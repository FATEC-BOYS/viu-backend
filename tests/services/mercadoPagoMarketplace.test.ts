import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})

import prisma from '../../src/database/client.js'
import { env } from '../../src/config/env.js'
import { diagnosticoOAuthMarketplace } from '../../src/utils/oauthLog.js'
import {
  cifrarCredencial, decifrarCredencial, statusMarketplace,
  iniciarMarketplace, concluirMarketplace, renovarMarketplaceSeNecessario,
  renovarMarketplacePendente, desvincularMarketplace,
} from '../../src/services/mercadoPagoMarketplaceService.js'

const db = prisma as any
const ID = 'designer-teste'
const original = { ...env }
const fakeFetch = vi.fn()
const token = {
  access_token: 'access-ficticio', refresh_token: 'refresh-ficticio',
  user_id: 12345, expires_in: 15552000, scope: 'read write offline_access',
  token_type: 'bearer', live_mode: false,
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(env, {
    MP_MARKETPLACE_OAUTH_ATIVO: true,
    MP_MARKETPLACE_MODO_TESTE: true,
    MP_MARKETPLACE_TEST_SELLER_ID: '',
    MP_MARKETPLACE_CLIENT_ID: '123456',
    MP_MARKETPLACE_CLIENT_SECRET: 'credencial-ficticia',
    MP_MARKETPLACE_REDIRECT_URI: 'https://api.example.test/marketplace/mercado-pago/callback',
    MP_MARKETPLACE_ENCRYPTION_KEY: 'aa'.repeat(32),
  })
  db.$queryRaw.mockResolvedValue([{ ativo: true, tipo: 'DESIGNER' }])
  db.mercadoPagoOAuthEstado.findUnique.mockResolvedValue(null)
  db.mercadoPagoOAuthEstado.deleteMany.mockResolvedValue({ count: 1 })
  db.mercadoPagoVinculo.findUnique.mockResolvedValue(null)
  db.mercadoPagoVinculo.create.mockResolvedValue({})
  db.mercadoPagoVinculo.update.mockReset().mockResolvedValue({})
  db.mercadoPagoVinculo.deleteMany.mockResolvedValue({ count: 0 })
  db.mercadoPagoVinculo.findFirst.mockResolvedValue(null)
  fakeFetch.mockReset().mockImplementation(async () =>
    new Response(JSON.stringify(token), { status: 200 }))
  vi.stubGlobal('fetch', fakeFetch)
})

afterEach(() => {
  Object.assign(env, original)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function preparar() {
  const inicio = await iniciarMarketplace(ID)
  const url = new URL(inicio.url)
  const state = url.searchParams.get('state')!
  const dados = db.mercadoPagoOAuthEstado.upsert.mock.calls[0][0].create
  db.mercadoPagoOAuthEstado.findUnique.mockResolvedValue(dados)
  return { url, state, dados }
}

describe('OAuth Mercado Pago em ambiente de teste', () => {
  it('desligado por flag ou em modo real: não consulta nem autoriza', async () => {
    env.MP_MARKETPLACE_OAUTH_ATIVO = false
    expect(await statusMarketplace(ID)).toEqual({ disponivel: false, conectado: false })
    await expect(iniciarMarketplace(ID)).rejects.toThrow('não está disponível')
    env.MP_MARKETPLACE_OAUTH_ATIVO = true
    env.MP_MARKETPLACE_MODO_TESTE = false
    await expect(iniciarMarketplace(ID)).rejects.toThrow('não está disponível')
    expect(db.$transaction).not.toHaveBeenCalled()
    expect(fakeFetch).not.toHaveBeenCalled()
  })

  it('cifra com IV aleatório e autentica o contexto', () => {
    const c = cifrarCredencial('segredo-ficticio', 'usuario:a')
    expect(c).not.toContain('segredo-ficticio')
    expect(c).not.toBe(cifrarCredencial('segredo-ficticio', 'usuario:a'))
    expect(decifrarCredencial(c, 'usuario:a')).toBe('segredo-ficticio')
    expect(() => decifrarCredencial(c, 'usuario:b')).toThrow()
  })

  it('gera state de uso único e PKCE S256, guarda hash e verifier cifrado', async () => {
    const { url, state, dados } = await preparar()
    expect(url.origin + url.pathname).toBe('https://auth.mercadopago.com.br/authorization')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('client_id')).toBe('123456')
    expect(dados.stateHash).toBe(createHash('sha256').update(state).digest('base64url'))
    expect(JSON.stringify(dados)).not.toContain(state)
    const verifier = decifrarCredencial(dados.verificadorCifrado, 'oauth:' + ID + ':' + dados.stateHash)
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'))
    expect(dados.expiraEm.getTime() - Date.now()).toBeGreaterThan(590000)
    expect(dados.expiraEm.getTime() - Date.now()).toBeLessThanOrEqual(600000)
    expect(url.toString()).not.toContain(env.MP_MARKETPLACE_CLIENT_SECRET)
  })

  it('não permite iniciar vínculo por conta inativa', async () => {
    db.$queryRaw.mockResolvedValue([{ ativo: false, tipo: 'DESIGNER' }])
    await expect(iniciarMarketplace(ID)).rejects.toThrow('designers ativos')
    expect(db.mercadoPagoOAuthEstado.upsert).not.toHaveBeenCalled()
  })

  it('recusa o state de outro usuário e o state expirado', async () => {
    const { state, dados } = await preparar()
    await expect(concluirMarketplace('outro-designer', state, 'codigo')).rejects.toThrow('inválida')
    db.mercadoPagoOAuthEstado.findUnique.mockResolvedValue({ ...dados, expiraEm: new Date(0) })
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('inválida')
    expect(db.mercadoPagoOAuthEstado.deleteMany).not.toHaveBeenCalled()
    expect(fakeFetch).not.toHaveBeenCalled()
  })

  it('recusa replay já consumido', async () => {
    const { state } = await preparar()
    db.mercadoPagoOAuthEstado.deleteMany.mockResolvedValue({ count: 0 })
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('já utilizada')
    expect(fakeFetch).not.toHaveBeenCalled()
  })

  it('consome a tentativa cancelada sem trocar código', async () => {
    const { state } = await preparar()
    await expect(concluirMarketplace(ID, state, null)).resolves.toBe('cancelado')
    expect(db.mercadoPagoOAuthEstado.deleteMany).toHaveBeenCalledTimes(1)
    expect(fakeFetch).not.toHaveBeenCalled()
  })

  it('troca código com PKCE e test_token, salva somente credenciais cifradas', async () => {
    const { state, dados } = await preparar()
    await expect(concluirMarketplace(ID, state, 'codigo')).resolves.toBe('conectado')
    const [url, options] = fakeFetch.mock.calls[0]
    expect(url).toBe('https://api.mercadopago.com/oauth/token')
    const body = JSON.parse(options.body)
    expect(body.test_token).toBe('true')
    expect(body.code_verifier).toBe(decifrarCredencial(dados.verificadorCifrado, 'oauth:' + ID + ':' + dados.stateHash))
    expect(options.redirect).toBe('error')
    const registro = db.mercadoPagoVinculo.create.mock.calls[0][0].data
    expect(registro.mpUserId).toBe('12345')
    expect(registro.modoTeste).toBe(true)
    expect(decifrarCredencial(registro.accessTokenCifrado, 'access:' + ID + ':12345')).toBe(token.access_token)
    expect(decifrarCredencial(registro.refreshTokenCifrado, 'refresh:' + ID + ':12345')).toBe(token.refresh_token)
    expect(JSON.stringify(registro)).not.toContain(token.access_token)
    expect(JSON.stringify(registro)).not.toContain(token.refresh_token)
  })

  it('não grava credenciais reais ou insuficientes', async () => {
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode: true })))
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('ambiente compatível')
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
    expect(db.mercadoPagoVinculo.update).not.toHaveBeenCalled()
  })

  it('resposta inválida não expõe o corpo do provedor', async () => {
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response('segredo-ficticio', { status: 400 }))
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('HTTP 400')
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it('registra apenas HTTP e código permitido, sem mensagem ou segredos do provedor', async () => {
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'segredo-ficticio' }), { status: 400 }))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'provedor_recusou', httpStatus: 400, codigoProvedor: 'invalid_grant' })
    expect(JSON.stringify(diagnosticoOAuthMarketplace(erro))).not.toContain('segredo-ficticio')
  })

  it('não registra códigos arbitrários devolvidos pelo provedor', async () => {
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'segredo-ficticio' }), { status: 401 }))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'provedor_recusou', httpStatus: 401, codigoProvedor: 'unknown' })
  })

  it('distingue resposta inválida, sem incluir valores de campos', async () => {
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, expires_in: 'segredo-ficticio' })))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'resposta_campos_invalidos', camposInvalidos: ['expires_in'] })
  })

  it('classifica credencial real sem gravar vínculo', async () => {
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode: true })))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'token_real_recusado' })
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it('classifica escopos insuficientes sem gravar segredo ou escopo bruto', async () => {
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, scope: 'read segredo-ficticio' })))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'escopo_insuficiente', permissoes: { write: false, offlineAccess: false, readOuPayments: true } })
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it.each([undefined, null, 'false', 0, '0'])('admite modo compatível %s exclusivamente para o ID de teste confirmado', async (live_mode) => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode })))
    await expect(concluirMarketplace(ID, state, 'codigo')).resolves.toBe('conectado')
    expect(db.mercadoPagoVinculo.create.mock.calls[0][0].data.modoTeste).toBe(true)
  })

  it('recusa resposta sem live_mode se nenhum vendedor de teste foi autorizado', async () => {
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode: undefined })))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'modo_teste_indeterminado', tipoModo: 'ausente' })
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it.each([undefined, false])('recusa vendedor diferente do autorizado mesmo com live_mode=%s', async (live_mode) => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '99999'
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode })))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'vendedor_teste_nao_autorizado' })
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it.each([true, 'true', 1, '1'])('rejeita indicação real %s até para vendedor autorizado', async (live_mode) => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode })))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'token_real_recusado' })
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it('recusa modo desconhecido mesmo para vendedor autorizado', async () => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode: 'modo-desconhecido' })))
    const erro = await concluirMarketplace(ID, state, 'codigo').catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'modo_teste_indeterminado', tipoModo: 'texto' })
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it('não sobrescreve vínculo de outro vendedor', async () => {
    const { state } = await preparar()
    db.mercadoPagoVinculo.findUnique.mockResolvedValue({ mpUserId: '99999', modoTeste: true })
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('outro vendedor')
    expect(db.mercadoPagoVinculo.update).not.toHaveBeenCalled()
  })

  it('status não retorna credenciais nem identificadores do vendedor', async () => {
    const expiraEm = new Date(Date.now() + 60000)
    db.mercadoPagoVinculo.findUnique.mockResolvedValue({ expiraEm, modoTeste: true })
    const res = await statusMarketplace(ID)
    expect(res).toEqual({ disponivel: true, conectado: true, expiraEm, modoTeste: true })
    expect(db.mercadoPagoVinculo.findUnique).toHaveBeenCalledWith({
      where: { usuarioId: ID }, select: { expiraEm: true, modoTeste: true, requerReconexao: true },
    })
  })
})

describe('ciclo de vida do vínculo piloto', () => {
  function vinculo(expiraEm = new Date(Date.now() + 60_000)) {
    return {
      usuarioId: ID, mpUserId: '12345', modoTeste: true, expiraEm,
      accessTokenCifrado: cifrarCredencial('access-antigo-ficticio', 'access:' + ID + ':12345'),
      refreshTokenCifrado: cifrarCredencial('refresh-antigo-ficticio', 'refresh:' + ID + ':12345'),
      escopo: 'read write offline_access',
    }
  }

  it('não faz refresh sem allowlist, com flag desligada ou fora do modo teste', async () => {
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('ignorado')
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    env.MP_MARKETPLACE_MODO_TESTE = false
    expect(await renovarMarketplacePendente()).toBe('ignorado')
    env.MP_MARKETPLACE_MODO_TESTE = true
    env.MP_MARKETPLACE_OAUTH_ATIVO = false
    expect(await renovarMarketplacePendente()).toBe('ignorado')
    expect(fakeFetch).not.toHaveBeenCalled()
  })

  it('não renova cedo demais ou para outro vendedor', async () => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo(new Date(Date.now() + 30 * 86400000)))
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('ignorado')
    db.mercadoPagoVinculo.findUnique.mockResolvedValue({ ...vinculo(), mpUserId: '99999' })
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('ignorado')
    db.mercadoPagoVinculo.findUnique.mockResolvedValue({ ...vinculo(), modoTeste: false })
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('ignorado')
    expect(fakeFetch).not.toHaveBeenCalled()
  })

  it('renova ambos os tokens sob o lock e nunca reutiliza o refresh anterior', async () => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    const antigo = vinculo()
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(antigo)
    db.mercadoPagoVinculo.update.mockImplementation(async ({ data }: any) => {
      db.mercadoPagoVinculo.findUnique.mockResolvedValue({ ...antigo, ...data })
      return {}
    })
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('renovado')
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('ignorado')
    expect(fakeFetch).toHaveBeenCalledTimes(1)
    const [url, opts] = fakeFetch.mock.calls[0]
    expect(url).toBe('https://api.mercadopago.com/oauth/token')
    expect(JSON.parse(opts.body)).toMatchObject({ grant_type: 'refresh_token', test_token: 'true', refresh_token: 'refresh-antigo-ficticio' })
    expect(JSON.parse(opts.body)).not.toHaveProperty('code')
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(fakeFetch.mock.invocationCallOrder[0])
    const dados = db.mercadoPagoVinculo.update.mock.calls[0][0].data
    expect(decifrarCredencial(dados.accessTokenCifrado, 'access:' + ID + ':12345')).toBe(token.access_token)
    expect(decifrarCredencial(dados.refreshTokenCifrado, 'refresh:' + ID + ':12345')).toBe(token.refresh_token)
    expect(dados.expiraEm.getTime()).toBeGreaterThan(antigo.expiraEm.getTime())
    expect(JSON.stringify(dados)).not.toContain(token.refresh_token)
  })

  it.each([{ live_mode: true }, { user_id: 99999 }, { scope: 'read' }])('recusa refresh fora das regras %j', async (alteracao) => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo())
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, ...alteracao })))
    await expect(renovarMarketplaceSeNecessario(ID)).rejects.toThrow()
    expect(db.mercadoPagoVinculo.update).not.toHaveBeenCalled()
    expect(db.mercadoPagoVinculo.deleteMany).not.toHaveBeenCalled()
  })

  it('mantém vínculo em erro temporário sem expor resposta', async () => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo())
    fakeFetch.mockRejectedValue(new Error('segredo-ficticio'))
    const erro = await renovarMarketplaceSeNecessario(ID).catch(e => e)
    expect(diagnosticoOAuthMarketplace(erro)).toEqual({ oauthMotivo: 'provedor_indisponivel' })
    expect(db.mercadoPagoVinculo.update).not.toHaveBeenCalled()
    expect(db.mercadoPagoVinculo.deleteMany).not.toHaveBeenCalled()
  })

  it('invalid_grant limpa o vínculo e exige nova autorização', async () => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo())
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'segredo-ficticio' }), { status: 400 }))
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('reconectar')
    expect(db.mercadoPagoVinculo.deleteMany).toHaveBeenCalledWith({ where: { usuarioId: ID, modoTeste: true } })
    expect(db.mercadoPagoVinculo.update).not.toHaveBeenCalled()
  })

  it('job procura apenas vínculo fictício permitido com vencimento próximo', async () => {
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
    db.mercadoPagoVinculo.findFirst.mockResolvedValue({ usuarioId: ID })
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo())
    expect(await renovarMarketplacePendente()).toBe('renovado')
    expect(db.mercadoPagoVinculo.findFirst).toHaveBeenCalledWith({
      where: { mpUserId: '12345', modoTeste: true, expiraEm: { lte: expect.any(Date) } },
      select: { usuarioId: true },
    })
  })

  it('desvincula somente o próprio vínculo e invalida state pendente de forma idempotente', async () => {
    db.mercadoPagoVinculo.deleteMany.mockResolvedValue({ count: 1 })
    expect(await desvincularMarketplace(ID)).toMatchObject({ conectado: false, modoTeste: true, expiraEm: null })
    db.mercadoPagoVinculo.deleteMany.mockResolvedValue({ count: 0 })
    expect(await desvincularMarketplace(ID)).toMatchObject({ conectado: false })
    expect(db.mercadoPagoOAuthEstado.deleteMany).toHaveBeenCalledWith({ where: { usuarioId: ID } })
    expect(db.mercadoPagoVinculo.deleteMany).toHaveBeenCalledWith({ where: { usuarioId: ID, modoTeste: true } })
    expect(fakeFetch).not.toHaveBeenCalled()
  })

  it('preserva o vínculo de produção enquanto houver Pix por conciliar', async () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
    Object.assign(env, { NODE_ENV: 'production', MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: true,
      MP_MARKETPLACE_MODO_TESTE: false, MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: false })
    db.mercadoPagoVinculo.deleteMany.mockClear()
    db.marketplacePix.findFirst.mockResolvedValueOnce({ id: 'pendente' })
    await expect(desvincularMarketplace(ID)).rejects.toThrow('Pix pendente')
    expect(db.mercadoPagoVinculo.deleteMany).not.toHaveBeenCalled()
  })

  it('preserva a identidade e limpa os tokens revogados quando há Pix pendente', async () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
    Object.assign(env, { NODE_ENV: 'production', MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: true,
      MP_MARKETPLACE_MODO_TESTE: false, MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: false })
    db.mercadoPagoVinculo.findUnique.mockResolvedValue({
      usuarioId: ID, mpUserId: '12345', modoTeste: false, expiraEm: new Date(0),
      refreshTokenCifrado: cifrarCredencial('refresh-ficticio', 'refresh:' + ID + ':12345'),
    })
    db.marketplacePix.findFirst.mockResolvedValueOnce({ id: 'pendente' })
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }))
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('reconectar')
    expect(db.mercadoPagoVinculo.update).toHaveBeenCalledWith({ where: { usuarioId: ID }, data: {
      requerReconexao: true, expiraEm: new Date(0), accessTokenCifrado: '', refreshTokenCifrado: '',
    } })
    expect(db.mercadoPagoVinculo.deleteMany).not.toHaveBeenCalled()
    db.mercadoPagoVinculo.findUnique.mockResolvedValue({ modoTeste: false, requerReconexao: true, expiraEm: new Date(0) })
    expect(await statusMarketplace(ID)).toMatchObject({ conectado: false })
    expect(await renovarMarketplaceSeNecessario(ID)).toBe('reconectar')
    expect(fakeFetch).toHaveBeenCalledTimes(1)
  })

  it('reconecta o mesmo vendedor e recusa trocar a conta de um Pix pendente', async () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
    Object.assign(env, { NODE_ENV: 'production', MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: true,
      MP_MARKETPLACE_MODO_TESTE: false, MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: false })
    const vinculo = { usuarioId: ID, mpUserId: '12345', modoTeste: false, requerReconexao: true, expiraEm: new Date(0) }
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo)
    const { state } = await preparar()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode: true, user_id: 99999 })))
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('outro vendedor')
    expect(db.mercadoPagoVinculo.update).not.toHaveBeenCalled()
    fakeFetch.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode: true })))
    await expect(concluirMarketplace(ID, state, 'outro-codigo')).resolves.toBe('conectado')
    expect(db.mercadoPagoVinculo.update).toHaveBeenCalledWith({ where: { usuarioId: ID },
      data: expect.objectContaining({ mpUserId: '12345', requerReconexao: false }) })
  })

  it('callback atrasado após desvinculação não recria o vínculo', async () => {
    const { state } = await preparar()
    await desvincularMarketplace(ID)
    db.mercadoPagoOAuthEstado.findUnique.mockResolvedValue(null)
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('inválida')
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
    expect(fakeFetch).not.toHaveBeenCalled()
  })
})

describe('staging com vendedor fictício: credencial de produção da conta de teste', () => {
  const conta = { id: 12345, tags: ['test_user'], site_id: 'MLB' }
  const responder = (dadosConta: unknown, live_mode: unknown = true) =>
    fakeFetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
      String(url).endsWith('/users/me') ? dadosConta : { ...token, live_mode })))

  beforeEach(() => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'staging')
    env.MP_MARKETPLACE_TEST_SELLER_ID = '12345'
  })

  it('pede o token sem test_token e aceita live_mode=true após confirmar a conta', async () => {
    const { state } = await preparar()
    responder(conta)
    await expect(concluirMarketplace(ID, state, 'codigo')).resolves.toBe('conectado')
    expect(JSON.parse(fakeFetch.mock.calls[0][1].body)).not.toHaveProperty('test_token')
    expect(db.mercadoPagoVinculo.create.mock.calls[0][0].data.modoTeste).toBe(true)
  })

  it.each([
    ['sem a tag de teste', { ...conta, tags: [] }],
    ['com outro ID', { ...conta, id: 999 }],
    ['de outro país', { ...conta, site_id: 'MLA' }],
  ])('recusa conta %s', async (_nome, dadosConta) => {
    const { state } = await preparar()
    responder(dadosConta)
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('vendedora de teste')
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it('fora de staging nada muda: segue pedindo test_token e recusando credencial real', async () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'preview')
    const { state } = await preparar()
    responder(conta)
    await expect(concluirMarketplace(ID, state, 'codigo')).rejects.toThrow('ambiente compatível')
    expect(JSON.parse(fakeFetch.mock.calls[0][1].body).test_token).toBe('true')
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })
})
