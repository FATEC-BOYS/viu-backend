import { describe, expect, it } from 'vitest'
import { verificarPreparoMercadoPago } from '../../src/utils/mercadoPagoPreflight.js'

const config = {
  NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'production',
  API_PUBLIC_URL: 'https://api.example.com', FRONTEND_URL: 'https://app.example.com',
  ALLOWED_ORIGINS: 'https://app.example.com',
  MP_MARKETPLACE_REDIRECT_URI: 'https://api.example.com/marketplace/mercado-pago/callback',
  MP_MARKETPLACE_CLIENT_ID: '12345', MP_MARKETPLACE_CLIENT_SECRET: 'segredo-de-teste',
  MP_MARKETPLACE_ENCRYPTION_KEY: 'a'.repeat(64), MP_ACCESS_TOKEN: 'token-de-teste',
  MP_WEBHOOK_SECRET: 'webhook-de-teste', MP_MARKETPLACE_PIX_WEBHOOK_SECRET: 'pix-de-teste',
}

describe('preparo Mercado Pago', () => {
  it('avalia flags propostas sem alterar o ambiente ou expor valores', () => {
    const antes = { ...config }
    const resultado = verificarPreparoMercadoPago(config, 'pix')
    expect(resultado.problemas).toEqual([])
    expect(resultado.flags).toMatchObject({ COBRANCA_ATIVA: 'true', MP_MARKETPLACE_PIX_ATIVO: 'true',
      MP_MARKETPLACE_MODO_TESTE: 'false', MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: 'true' })
    expect(config).toEqual(antes)
    expect(JSON.stringify(resultado)).not.toContain('segredo-de-teste')
  })
  it('separa OAuth da cobrança e do webhook Pix', () => {
    const ambiente = { ...config, MP_ACCESS_TOKEN: '', MP_WEBHOOK_SECRET: '', MP_MARKETPLACE_PIX_WEBHOOK_SECRET: '' }
    expect(verificarPreparoMercadoPago(ambiente, 'oauth').problemas).toEqual([])
    expect(verificarPreparoMercadoPago(ambiente, 'pix').problemas).toEqual([
      'MP_ACCESS_TOKEN', 'MP_WEBHOOK_SECRET', 'MP_MARKETPLACE_PIX_WEBHOOK_SECRET',
    ])
  })
  it('rejeita ambientes, URLs e chaves incompatíveis sem revelar valores', () => {
    const r = verificarPreparoMercadoPago({ ...config, RAILWAY_ENVIRONMENT_NAME: 'staging',
      API_PUBLIC_URL: 'http://api.example.com', MP_MARKETPLACE_CLIENT_ID: 'invalido',
      MP_MARKETPLACE_ENCRYPTION_KEY: 'segredo-curto',
      MP_MARKETPLACE_REDIRECT_URI: 'https://outro.example.com/callback',
      ALLOWED_ORIGINS: '*',
    }, 'pix')
    expect(r.problemas).toEqual(expect.arrayContaining(['RAILWAY_ENVIRONMENT_NAME', 'API_PUBLIC_URL',
      'MP_MARKETPLACE_CLIENT_ID', 'MP_MARKETPLACE_ENCRYPTION_KEY', 'MP_MARKETPLACE_REDIRECT_URI', 'ALLOWED_ORIGINS']))
    expect(JSON.stringify(r)).not.toContain('segredo-curto')
  })
})
