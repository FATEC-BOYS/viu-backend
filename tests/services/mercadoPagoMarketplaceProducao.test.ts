import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  return { default: criarPrismaMock() }
})

import prisma from '../../src/database/client.js'
import { env } from '../../src/config/env.js'
import {
  cifrarCredencial, decifrarCredencial, iniciarMarketplace, concluirMarketplace,
  statusMarketplace, renovarMarketplaceSeNecessario, renovarMarketplacePendente, desvincularMarketplace,
} from '../../src/services/mercadoPagoMarketplaceService.js'

const db = prisma as any
const original = { ...env }
const fetchProvedor = vi.fn()
const id = 'designer-producao-ficticio'
const token = {
  access_token: 'access-sintetico', refresh_token: 'refresh-sintetico', user_id: 12345,
  expires_in: 15552000, scope: 'read write offline_access', token_type: 'bearer', live_mode: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
  Object.assign(env, {
    NODE_ENV: 'production', MP_MARKETPLACE_OAUTH_ATIVO: true, MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: true,
    MP_MARKETPLACE_MODO_TESTE: false, MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: false,
    MP_MARKETPLACE_TEST_SELLER_ID: '', MP_MARKETPLACE_CLIENT_ID: '123456',
    MP_MARKETPLACE_CLIENT_SECRET: 'segredo-sintetico',
    MP_MARKETPLACE_REDIRECT_URI: 'https://api.example.com/marketplace/mercado-pago/callback',
    MP_MARKETPLACE_ENCRYPTION_KEY: 'ab'.repeat(32),
  })
  db.$queryRaw.mockResolvedValue([{ ativo: true, tipo: 'DESIGNER' }])
  db.mercadoPagoOAuthEstado.findUnique.mockResolvedValue(null)
  db.mercadoPagoOAuthEstado.deleteMany.mockResolvedValue({ count: 1 })
  db.mercadoPagoVinculo.findUnique.mockResolvedValue(null)
  db.mercadoPagoVinculo.findMany.mockResolvedValue([])
  db.mercadoPagoVinculo.create.mockResolvedValue({})
  db.mercadoPagoVinculo.update.mockResolvedValue({})
  db.mercadoPagoVinculo.deleteMany.mockResolvedValue({ count: 1 })
  fetchProvedor.mockReset().mockImplementation(async () => new Response(JSON.stringify(token)))
  vi.stubGlobal('fetch', fetchProvedor)
})

afterEach(() => {
  Object.assign(env, original)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function preparar() {
  const inicio = await iniciarMarketplace(id)
  const state = new URL(inicio.url).searchParams.get('state')!
  const dados = db.mercadoPagoOAuthEstado.upsert.mock.calls.at(-1)[0].create
  db.mercadoPagoOAuthEstado.findUnique.mockResolvedValue(dados)
  return { state, dados }
}

function vinculo() {
  return {
    usuarioId: id, mpUserId: '12345', modoTeste: false, expiraEm: new Date(Date.now() + 60000),
    accessTokenCifrado: cifrarCredencial('access-antigo', 'access:' + id + ':12345'),
    refreshTokenCifrado: cifrarCredencial('refresh-antigo', 'refresh:' + id + ':12345'),
    escopo: 'read write offline_access',
  }
}

describe('OAuth de produção protegido por flags', () => {
  it('troca código sem test_token e persiste tokens cifrados de produção', async () => {
    const { state, dados } = await preparar()
    expect(() => decifrarCredencial(dados.verificadorCifrado, 'oauth:' + id + ':' + dados.stateHash)).toThrow()
    await expect(concluirMarketplace(id, state, 'codigo')).resolves.toBe('conectado')
    expect(JSON.parse(fetchProvedor.mock.calls[0][1].body)).toMatchObject({ grant_type: 'authorization_code', test_token: 'false' })
    const registro = db.mercadoPagoVinculo.create.mock.calls[0][0].data
    expect(registro.modoTeste).toBe(false)
    expect(decifrarCredencial(registro.accessTokenCifrado, 'access:' + id + ':12345')).toBe(token.access_token)
    expect(JSON.stringify(registro)).not.toContain(token.refresh_token)
  })

  it.each([false, undefined, null, 'true', 1])('recusa live_mode não confirmado %s', async (live_mode) => {
    const { state } = await preparar()
    fetchProvedor.mockResolvedValue(new Response(JSON.stringify({ ...token, live_mode })))
    await expect(concluirMarketplace(id, state, 'codigo')).rejects.toThrow('produção')
    expect(db.mercadoPagoVinculo.create).not.toHaveBeenCalled()
  })

  it('recusa concluir estado iniciado em outro ambiente', async () => {
    const { state } = await preparar()
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'staging')
    env.MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO = false
    env.MP_MARKETPLACE_MODO_TESTE = true
    await expect(concluirMarketplace(id, state, 'codigo')).rejects.toThrow('inválida')
    expect(fetchProvedor).not.toHaveBeenCalled()
  })

  it('não autoriza produção sem as flags e o ambiente corretos', async () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'staging')
    expect(await statusMarketplace(id)).toEqual({ disponivel: false, conectado: false })
    await expect(iniciarMarketplace(id)).rejects.toThrow('não está disponível')
    expect(fetchProvedor).not.toHaveBeenCalled()
  })

  it('status e desvinculação separam vínculos reais e de teste', async () => {
    const atual = vinculo()
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(atual)
    expect(await statusMarketplace(id)).toMatchObject({ disponivel: true, conectado: true, modoTeste: false })
    await desvincularMarketplace(id)
    expect(db.mercadoPagoVinculo.deleteMany).toHaveBeenCalledWith({ where: { usuarioId: id, modoTeste: false } })
  })

  it('renova apenas o vínculo real correspondente e preserva o ID', async () => {
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo())
    expect(await renovarMarketplaceSeNecessario(id)).toBe('renovado')
    expect(JSON.parse(fetchProvedor.mock.calls[0][1].body)).toMatchObject({ grant_type: 'refresh_token', test_token: 'false', refresh_token: 'refresh-antigo' })
    expect(db.mercadoPagoVinculo.update.mock.calls[0][0].data.modoTeste).toBe(false)
    db.mercadoPagoVinculo.findUnique.mockResolvedValue({ ...vinculo(), modoTeste: true })
    expect(await renovarMarketplaceSeNecessario(id)).toBe('ignorado')
  })

  it('não troca o vendedor na renovação nem remove vínculo em falha transitória', async () => {
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo())
    fetchProvedor.mockResolvedValue(new Response(JSON.stringify({ ...token, user_id: 99999 })))
    await expect(renovarMarketplaceSeNecessario(id)).rejects.toThrow()
    expect(db.mercadoPagoVinculo.update).not.toHaveBeenCalled()
    expect(db.mercadoPagoVinculo.deleteMany).not.toHaveBeenCalled()
  })

  it('job encontra vínculos reais e sinaliza falhas sem expor tokens', async () => {
    db.mercadoPagoVinculo.findMany.mockResolvedValue([{ usuarioId: id }, { usuarioId: 'outro' }])
    db.mercadoPagoVinculo.findUnique.mockImplementation(async ({ where }: any) => where.usuarioId === id ? vinculo() : null)
    expect(await renovarMarketplacePendente()).toMatchObject({ modo: 'producao', renovados: 1, reconectar: 0, falhas: 0 })
    expect(db.mercadoPagoVinculo.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ modoTeste: false }),
    }))
    fetchProvedor.mockRejectedValue(new Error('segredo-sintetico'))
    expect(await renovarMarketplacePendente()).toMatchObject({ modo: 'producao', falhas: 1 })
  })

  it('invalid_grant remove somente o vínculo real', async () => {
    db.mercadoPagoVinculo.findUnique.mockResolvedValue(vinculo())
    fetchProvedor.mockResolvedValue(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }))
    expect(await renovarMarketplaceSeNecessario(id)).toBe('reconectar')
    expect(db.mercadoPagoVinculo.deleteMany).toHaveBeenCalledWith({ where: { usuarioId: id, modoTeste: false } })
  })
})
