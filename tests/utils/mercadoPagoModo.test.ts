import { describe, expect, it } from 'vitest'
import { modoMarketplace } from '../../src/utils/mercadoPagoModo.js'

const teste = {
  NODE_ENV: 'production', MP_MARKETPLACE_OAUTH_ATIVO: true,
  MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: false, MP_MARKETPLACE_MODO_TESTE: true,
  MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: false,
}
const producao = {
  ...teste, MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: true, MP_MARKETPLACE_MODO_TESTE: false,
}

describe('ambiente OAuth Mercado Pago', () => {
  it('mantém produção indisponível por padrão', () => {
    expect(modoMarketplace(teste, 'production')).toBeNull()
    expect(modoMarketplace({ ...producao, MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: false }, 'production')).toBeNull()
  })
  it('preserva o piloto de teste fora de produção', () => {
    expect(modoMarketplace(teste, 'staging')).toBe('teste')
    expect(modoMarketplace(teste, undefined)).toBe('teste')
  })
  it('exige ambiente e flags explícitos para produção', () => {
    expect(modoMarketplace(producao, 'production')).toBe('producao')
    for (const ambiente of ['staging', 'preview', undefined]) expect(modoMarketplace(producao, ambiente)).toBeNull()
    for (const alteracao of [
      { NODE_ENV: 'test' }, { MP_MARKETPLACE_OAUTH_ATIVO: false },
      { MP_MARKETPLACE_MODO_TESTE: true }, { MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: true },
    ]) expect(modoMarketplace({ ...producao, ...alteracao }, 'production')).toBeNull()
  })
})
