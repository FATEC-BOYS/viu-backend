import { describe, it, expect, afterEach } from 'vitest'
import Fastify, { FastifyInstance } from 'fastify'
import { setupErrorHandler } from '../../src/middleware/errorHandlerMiddleware.js'
import { RecusaDeRegra } from '../../src/utils/recusaDeRegra.js'

/**
 * A última rede: o que nenhum controller pegou.
 *
 * Antes, todo 4xx passava com a mensagem original em produção — inclusive o
 * inglês do framework ("Request body is too large", código `FST_*`) — e rota
 * inexistente respondia o 404 padrão do Fastify ecoando método e caminho.
 * Erro de domínio com frase do produto continua viajando como está.
 */

let app: FastifyInstance

async function montar() {
  app = Fastify({ logger: false })
  setupErrorHandler(app)
  app.get('/recusa', async () => {
    throw new RecusaDeRegra('Projeto concluído não pode mais mudar de status.')
  })
  app.get('/framework', async () => {
    const erro: any = new Error('Request body is too large')
    erro.statusCode = 413
    erro.code = 'FST_ERR_CTP_BODY_TOO_LARGE'
    throw erro
  })
  app.get('/quebra', async () => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:5432')
  })
  await app.ready()
  return app
}

afterEach(async () => {
  await app?.close()
})

describe('handler global de erros', () => {
  it('recusa de regra viaja com a frase do produto e 409', async () => {
    const res = await (await montar()).inject({ method: 'GET', url: '/recusa' })

    expect(res.statusCode).toBe(409)
    expect(res.json().message).toBe('Projeto concluído não pode mais mudar de status.')
  })

  it('erro do framework não vaza inglês nem código interno', async () => {
    const res = await (await montar()).inject({ method: 'GET', url: '/framework' })

    expect(res.statusCode).toBe(413)
    expect(res.json().message).toMatch(/máximo é 25 MB/)
    expect(res.body).not.toContain('FST_')
    expect(res.body).not.toContain('too large')
  })

  it('5xx não explica nem carrega stack', async () => {
    const res = await (await montar()).inject({ method: 'GET', url: '/quebra' })

    expect(res.statusCode).toBe(500)
    expect(res.json().message).toMatch(/Algo deu errado do nosso lado/)
    expect(res.body).not.toContain('ECONNREFUSED')
    expect(res.json()).not.toHaveProperty('stack')
  })

  it('rota inexistente responde em pt-BR sem ecoar o caminho', async () => {
    const res = await (await montar()).inject({ method: 'GET', url: '/nao-existe' })

    expect(res.statusCode).toBe(404)
    expect(res.json().message).toMatch(/Não encontramos/)
    expect(res.body).not.toContain('Route GET')
  })
})
