// O callback de OAuth contém state e código transitórios na query.
export const CALLBACK_MARKETPLACE = '/marketplace/mercado-pago/callback'

export function contemCallbackMarketplace(url: unknown): boolean {
  return typeof url === 'string' && url.includes(CALLBACK_MARKETPLACE)
}

export function urlSeguraParaLog(url: string | undefined): string | undefined {
  return contemCallbackMarketplace(url) ? CALLBACK_MARKETPLACE : url
}

type MotivoOAuthMarketplace =
  | 'state_formato_invalido' | 'state_inexistente' | 'state_outro_usuario' | 'state_expirado' | 'state_reutilizado'
  | 'codigo_invalido' | 'verificador_invalido' | 'provedor_indisponivel' | 'provedor_recusou'
  | 'resposta_json_invalida' | 'resposta_campos_invalidos' | 'token_real_recusado' | 'token_tipo_invalido'
  | 'escopo_insuficiente' | 'vendedor_ja_vinculado' | 'persistencia_falhou'
  | 'vendedor_teste_nao_autorizado' | 'modo_teste_indeterminado' | 'modo_producao_invalido'

type DetalhesOAuthMarketplace = {
  httpStatus?: number
  codigoProvedor?: 'invalid_client' | 'invalid_grant' | 'invalid_request' | 'invalid_scope' | 'unauthorized_client'
    | 'access_denied' | 'unsupported_grant_type' | 'invalid_token' | 'invalid_code' | 'invalid_test_user'
    | 'invalid_redirect_uri' | 'invalid_credentials' | 'unknown'
  camposInvalidos?: string[]
  tipoModo?: 'ausente' | 'nulo' | 'booleano' | 'texto' | 'numero' | 'outro'
  permissoes?: { write: boolean; offlineAccess: boolean; readOuPayments: boolean }
}

// Exponha somente categorias e metadados permitidos, nunca o objeto de erro bruto.
export class OAuthMarketplaceErro extends Error {
  constructor(readonly motivo: MotivoOAuthMarketplace, mensagem: string, readonly detalhes: DetalhesOAuthMarketplace = {}) {
    super(mensagem)
    this.name = 'OAuthMarketplaceErro'
  }
}

const codigosPermitidos = new Set([
  'invalid_client', 'invalid_grant', 'invalid_request', 'invalid_scope', 'unauthorized_client',
  'access_denied', 'unsupported_grant_type', 'invalid_token', 'invalid_code', 'invalid_test_user',
  'invalid_redirect_uri', 'invalid_credentials',
])

export function codigoOAuthSeguro(payload: unknown): DetalhesOAuthMarketplace['codigoProvedor'] {
  const codigo = (payload as { error?: unknown } | null)?.error
  return typeof codigo === 'string' && codigosPermitidos.has(codigo)
    ? codigo as DetalhesOAuthMarketplace['codigoProvedor'] : 'unknown'
}

export function diagnosticoOAuthMarketplace(erro: unknown) {
  if (erro instanceof OAuthMarketplaceErro) {
    return { oauthMotivo: erro.motivo, ...erro.detalhes }
  }
  return { oauthMotivo: 'erro_interno' }
}
