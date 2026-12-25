import test from 'node:test'
import assert from 'node:assert/strict'
import { verificarPreparacaoMercadoPago } from './mercado-pago-preflight.mjs'

const exemplo = () => ({
  RAILWAY_ENVIRONMENT_NAME: 'production',
  MP_MARKETPLACE_OAUTH_ATIVO: 'false',
  MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: 'false',
  MP_MARKETPLACE_MODO_TESTE: 'true',
  MP_MARKETPLACE_CLIENT_ID: '123456',
  MP_MARKETPLACE_CLIENT_SECRET: 'segredo-sintetico',
  MP_MARKETPLACE_ENCRYPTION_KEY: 'a'.repeat(64),
  FRONTEND_URL: 'https://viu.example.com',
  API_PUBLIC_URL: 'https://api.example.com',
  MP_MARKETPLACE_REDIRECT_URI: 'https://api.example.com/marketplace/mercado-pago/callback',
  ALLOWED_ORIGINS: 'https://viu.example.com,https://preview.example.com',
})

test('configuração completa continua desabilitada e não comprova operação real', () => {
  const r = verificarPreparacaoMercadoPago(exemplo())
  assert.equal(r.situacao, 'configuracao_sem_ativacao')
  assert.deepEqual(r.bloqueios, [])
  assert.deepEqual(r.pendencias, [])
  assert.match(r.limite, /restrita a testes/)
})

test('ambiente desconhecido e flags inesperadas bloqueiam o relatório', () => {
  const r = verificarPreparacaoMercadoPago({
    ...exemplo(), RAILWAY_ENVIRONMENT_NAME: 'staging',
    MP_MARKETPLACE_OAUTH_ATIVO: 'true', MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: 'true',
    MP_MARKETPLACE_MODO_TESTE: 'false',
  })
  assert.equal(r.situacao, 'bloqueado')
  assert.deepEqual(r.bloqueios, [
    'ambiente_producao_nao_confirmado', 'MP_MARKETPLACE_OAUTH_ATIVO',
    'MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO', 'MP_MARKETPLACE_MODO_TESTE',
  ])
})

test('ausências são informadas apenas pelo nome', () => {
  const r = verificarPreparacaoMercadoPago({ RAILWAY_ENVIRONMENT_NAME: 'production' })
  assert.equal(r.situacao, 'configuracao_incompleta')
  assert.ok(r.pendencias.includes('MP_MARKETPLACE_CLIENT_SECRET'))
  assert.equal(r.configuracao.find(x => x.nome === 'MP_MARKETPLACE_OAUTH_ATIVO').estado, 'padrao_seguro')
})

test('rejeita callback de outro host, caminho errado e parâmetros', () => {
  for (const callback of [
    'https://outro.example.com/marketplace/mercado-pago/callback',
    'https://api.example.com/errado',
    'https://api.example.com/marketplace/mercado-pago/callback?x=1',
    'http://api.example.com/marketplace/mercado-pago/callback',
  ]) {
    assert.ok(verificarPreparacaoMercadoPago({ ...exemplo(), MP_MARKETPLACE_REDIRECT_URI: callback })
      .pendencias.includes('MP_MARKETPLACE_REDIRECT_URI'))
  }
})

test('rejeita origens genéricas e ausência da origem do frontend', () => {
  for (const origens of ['*', 'https://outro.example.com', 'https://viu.example.com,*']) {
    assert.ok(verificarPreparacaoMercadoPago({ ...exemplo(), ALLOWED_ORIGINS: origens })
      .pendencias.includes('ALLOWED_ORIGINS'))
  }
})

test('rejeita chave inválida e URLs locais ou com credenciais', () => {
  const r = verificarPreparacaoMercadoPago({
    ...exemplo(), MP_MARKETPLACE_ENCRYPTION_KEY: 'curta',
    FRONTEND_URL: 'https://usuario:senha@viu.example.com',
    API_PUBLIC_URL: 'https://localhost',
  })
  for (const nome of ['MP_MARKETPLACE_ENCRYPTION_KEY', 'FRONTEND_URL', 'API_PUBLIC_URL']) {
    assert.ok(r.pendencias.includes(nome))
  }
})

test('não retorna valores de configuração nem valores inválidos', () => {
  const r = verificarPreparacaoMercadoPago({
    ...exemplo(), MP_MARKETPLACE_CLIENT_SECRET: 'SEGREDO-NAO-EXIBIR',
    MP_MARKETPLACE_CLIENT_ID: 'ID-INVALIDO-NAO-EXIBIR',
  })
  const saida = JSON.stringify(r)
  for (const valor of ['SEGREDO-NAO-EXIBIR', 'ID-INVALIDO-NAO-EXIBIR', 'viu.example.com', 'a'.repeat(64)]) {
    assert.ok(!saida.includes(valor))
  }
})

test('flags inválidas são bloqueadas sem revelar o conteúdo', () => {
  const r = verificarPreparacaoMercadoPago({ ...exemplo(), MP_MARKETPLACE_OAUTH_ATIVO: 'SEGREDO' })
  assert.ok(r.bloqueios.includes('MP_MARKETPLACE_OAUTH_ATIVO'))
  assert.ok(!JSON.stringify(r).includes('SEGREDO'))
})
