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
  iniciarMarketplace, concluirMarketplace,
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
  fakeFetch.mockReset().mockImplementation(async () =>
    new Response(JSON.stringify(token), { status: 200 }))
  vi.stubGlobal('fetch', fakeFetch)
})

afterEach(() => {
  Object.assign(env, original)
  vi.unstubAllGlobals()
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
      where: { usuarioId: ID }, select: { expiraEm: true, modoTeste: true },
    })
  })
})
