import { describe, expect, it } from 'vitest'
import type { FastifyRequest } from 'fastify'
import { chaveDeLogin, chavePorIp, chavePrivada } from '../../src/utils/authRateKeys.js'
import { criarJanelaDeslizante } from '../../src/utils/limiteEmMemoria.js'

function req(body: unknown, cookie = 'example-cookie'): FastifyRequest {
  return { ip: '192.0.2.10', body, cookies: { viu_token: cookie } } as unknown as FastifyRequest
}

describe('chaves privadas dos limites de autenticação', () => {
  it('não retém o e-mail, IP ou credencial, e normaliza o login', () => {
    const a = chaveDeLogin(req({ email: ' TEST@example.com ' }))
    expect(a).toBe(chaveDeLogin(req({ email: 'test@example.com' })))
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(a).not.toBe(chaveDeLogin(req({ email: 'other@example.com' })))
    expect(chavePrivada('refresh', 'synthetic-token')).not.toContain('synthetic-token')
  })

  it('não lança erro com corpo inválido nem aceita cookie como identidade de IP', () => {
    expect(() => chaveDeLogin(req({ email: { nested: true } }))).not.toThrow()
    expect(chavePorIp(req({}, 'one'))).toBe(chavePorIp(req({}, 'two')))
  })

  it('limita o tamanho da janela sem devolver cota excedida', () => {
    const janela = criarJanelaDeslizante(1000, 3)
    expect(janela.registrar('a', 0)).toBe(1)
    expect(janela.registrar('a', 1)).toBe(2)
    expect(janela.registrar('a', 2)).toBe(3)
    expect(janela.registrar('a', 3)).toBe(3)
    expect(janela.registrar('a', 1003)).toBe(1)
  })
})
