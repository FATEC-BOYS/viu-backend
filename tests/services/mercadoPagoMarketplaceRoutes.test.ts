import fastify from 'fastify'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { FastifyInstance } from 'fastify'

vi.mock('../../src/services/mercadoPagoMarketplaceService.js', () => ({
  statusMarketplace: vi.fn(),
  iniciarMarketplace: vi.fn(),
  concluirMarketplace: vi.fn(),
  desvincularMarketplace: vi.fn(),
}))
vi.mock('../../src/services/marketplacePixService.js', () => ({
  pixMarketplaceAtivo: vi.fn(() => false),
}))
vi.mock('../../src/middleware/authMiddleware.js', () => ({
  authenticate: async (request: any, reply: any) => {
    const tipo = request.headers['x-test-tipo']
    if (!tipo) return reply.status(401).send()
    request.usuario = { id: 'designer-teste', tipo, impersonadoPor: request.headers['x-test-impersonado'] }
  },
}))

import { mercadoPagoMarketplaceRoutes } from '../../src/routes/mercadoPagoMarketplace.js'
import { statusMarketplace, iniciarMarketplace, concluirMarketplace, desvincularMarketplace } from '../../src/services/mercadoPagoMarketplaceService.js'
import { pixMarketplaceAtivo } from '../../src/services/marketplacePixService.js'
import { env } from '../../src/config/env.js'

let app: FastifyInstance
const base = '/marketplace/mercado-pago'
const designer = { 'x-test-tipo': 'DESIGNER' }

beforeEach(async () => {
  vi.clearAllMocks()
  vi.mocked(pixMarketplaceAtivo).mockReturnValue(false)
  app = fastify()
  await app.register(mercadoPagoMarketplaceRoutes)
  await app.ready()
})
afterEach(async () => { await app.close() })

describe('rotas de vínculo Mercado Pago', () => {
  it('rejeita sessões ausentes, clientes e admins mesmo em callback', async () => {
    expect((await app.inject({ method: 'POST', url: base + '/conectar' })).statusCode).toBe(401)
    for (const tipo of ['CLIENTE', 'ADMIN']) {
      expect((await app.inject({ method: 'POST', url: base + '/conectar', headers: { 'x-test-tipo': tipo } })).statusCode).toBe(403)
      expect((await app.inject({ method: 'GET', url: base + '/callback?state=s&code=c', headers: { 'x-test-tipo': tipo } })).statusCode).toBe(403)
    }
    expect(iniciarMarketplace).not.toHaveBeenCalled()
    expect(concluirMarketplace).not.toHaveBeenCalled()
  })

  it('impede vínculo por impersonação inclusive no GET', async () => {
    const headers = { ...designer, 'x-test-impersonado': 'admin' }
    expect((await app.inject({ method: 'GET', url: base + '/callback?state=s&code=c', headers })).statusCode).toBe(403)
    expect(concluirMarketplace).not.toHaveBeenCalled()
  })

  it('status explicita o modo desativado e não recebe ID de outro usuário', async () => {
    vi.mocked(statusMarketplace).mockResolvedValue({ disponivel: false, conectado: false })
    const res = await app.inject({ method: 'GET', url: base + '/status?usuarioId=outro', headers: designer })
    expect(res.statusCode).toBe(200)
    expect(res.json().data).toEqual({ disponivel: false, conectado: false, pixDisponivel: false })
    expect(statusMarketplace).toHaveBeenCalledWith('designer-teste')
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('informa a disponibilidade do Pix somente com OAuth disponível e split ativo', async () => {
    vi.mocked(statusMarketplace).mockResolvedValue({ disponivel: true, conectado: true, modoTeste: false })
    vi.mocked(pixMarketplaceAtivo).mockReturnValue(true)
    const res = await app.inject({ method: 'GET', url: base + '/status', headers: designer })
    expect(res.json().data.pixDisponivel).toBe(true)
    vi.mocked(statusMarketplace).mockResolvedValue({ disponivel: false, conectado: false })
    const desligado = await app.inject({ method: 'GET', url: base + '/status', headers: designer })
    expect(desligado.json().data.pixDisponivel).toBe(false)
  })

  it('callback autorizado redireciona sem código e state', async () => {
    vi.mocked(concluirMarketplace).mockResolvedValue('conectado')
    const res = await app.inject({ method: 'GET', url: base + '/callback?state=s&code=c', headers: designer })
    expect(res.statusCode).toBe(303)
    expect(res.headers.location).toBe(new URL('/perfil?mercadoPago=conectado', env.FRONTEND_URL).toString())
    expect(res.headers['referrer-policy']).toBe('no-referrer')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(concluirMarketplace).toHaveBeenCalledWith('designer-teste', 's', 'c')
  })

  it('callback falho redireciona sem expor erro ou segredos', async () => {
    vi.mocked(concluirMarketplace).mockRejectedValue(new Error('segredo-ficticio'))
    const res = await app.inject({ method: 'GET', url: base + '/callback?state=s&code=c', headers: designer })
    expect(res.statusCode).toBe(303)
    expect(res.headers.location).toBe(new URL('/perfil?mercadoPago=erro', env.FRONTEND_URL).toString())
    expect(res.body).not.toContain('segredo-ficticio')
  })

  it('callback ambíguo não troca código', async () => {
    const res = await app.inject({ method: 'GET', url: base + '/callback?state=s&code=c&error=access_denied', headers: designer })
    expect(res.statusCode).toBe(303)
    expect(res.headers.location).toBe(new URL('/perfil?mercadoPago=erro', env.FRONTEND_URL).toString())
    expect(concluirMarketplace).not.toHaveBeenCalled()
  })
})

describe('desvinculação OAuth', () => {
  it('exige designer próprio, sem impersonação', async () => {
    for (const headers of [{}, { 'x-test-tipo': 'CLIENTE' }, { 'x-test-tipo': 'ADMIN' }, { ...designer, 'x-test-impersonado': 'admin' }]) {
      const res = await app.inject({ method: 'POST', url: base + '/desvincular', headers })
      expect([401, 403]).toContain(res.statusCode)
    }
    expect(desvincularMarketplace).not.toHaveBeenCalled()
  })
  it('ignora ID fornecido no corpo e retorna apenas status seguro', async () => {
    vi.mocked(desvincularMarketplace).mockResolvedValue({ disponivel: true, conectado: false, modoTeste: true, expiraEm: null })
    const res = await app.inject({ method: 'POST', url: base + '/desvincular', headers: designer, payload: { usuarioId: 'outro' } })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(desvincularMarketplace).toHaveBeenCalledWith('designer-teste')
    expect(res.json().data.conectado).toBe(false)
  })
  it('falha sem vazar informação interna', async () => {
    vi.mocked(desvincularMarketplace).mockRejectedValue(new Error('segredo-ficticio'))
    const res = await app.inject({ method: 'POST', url: base + '/desvincular', headers: designer })
    expect(res.statusCode).toBe(500)
    expect(res.body).not.toContain('segredo-ficticio')
  })
})
