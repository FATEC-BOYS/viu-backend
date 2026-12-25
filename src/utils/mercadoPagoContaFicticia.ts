import { env } from '../config/env.js'

/**
 * Staging com um vendedor fictício escolhido a dedo.
 *
 * Só aqui o vínculo usa as credenciais de PRODUÇÃO da conta de teste — a
 * combinação que o Checkout Pro espera ao abrir o `init_point`. Com `test_token`
 * a credencial é de um ambiente e o link, de outro.
 *
 * Essas credenciais podem vir com `live_mode: true` mesmo sem dinheiro real. Por
 * isso a garantia deixa de ser essa flag e passa a ser a identidade da conta:
 * ID autorizado na variável + tag `test_user` confirmada pelo provedor.
 */
export function usaVendedorFicticio(): boolean {
  return process.env.RAILWAY_ENVIRONMENT_NAME === 'staging' && /^\d{1,20}$/.test(env.MP_MARKETPLACE_TEST_SELLER_ID)
}

/** A resposta de `/users/me` é a da conta fictícia autorizada? */
export function ehVendedorFicticio(conta: unknown): boolean {
  const c = conta as { id?: unknown; tags?: unknown; site_id?: unknown } | null
  return !!c && !!env.MP_MARKETPLACE_TEST_SELLER_ID && String(c.id) === env.MP_MARKETPLACE_TEST_SELLER_ID &&
    Array.isArray(c.tags) && c.tags.includes('test_user') && c.site_id === 'MLB'
}
