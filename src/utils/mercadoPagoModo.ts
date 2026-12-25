export type ModoMarketplace = 'teste' | 'producao'

type Configuracao = {
  NODE_ENV: string
  MP_MARKETPLACE_OAUTH_ATIVO: boolean
  MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO: boolean
  MP_MARKETPLACE_MODO_TESTE: boolean
  MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO: boolean
}

// Produção exige autorização explícita e ambiente Railway correto.
// O checkout real continua indisponível neste estágio.
export function modoMarketplace(config: Configuracao, railwayAmbiente: string | undefined): ModoMarketplace | null {
  if (!config.MP_MARKETPLACE_OAUTH_ATIVO) return null
  if (config.MP_MARKETPLACE_OAUTH_PRODUCAO_ATIVO) {
    return config.NODE_ENV === 'production' && railwayAmbiente === 'production' &&
      !config.MP_MARKETPLACE_MODO_TESTE && !config.MP_MARKETPLACE_CHECKOUT_TESTE_ATIVO
      ? 'producao' : null
  }
  return config.MP_MARKETPLACE_MODO_TESTE && railwayAmbiente !== 'production' ? 'teste' : null
}
