// O callback de OAuth contém state e código transitórios na query.
export const CALLBACK_MARKETPLACE = '/marketplace/mercado-pago/callback'

export function contemCallbackMarketplace(url: unknown): boolean {
  return typeof url === 'string' && url.includes(CALLBACK_MARKETPLACE)
}

export function urlSeguraParaLog(url: string | undefined): string | undefined {
  return contemCallbackMarketplace(url) ? CALLBACK_MARKETPLACE : url
}
