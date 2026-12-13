import { MercadoPagoConfig, Payment, PaymentRefund, PreApproval } from 'mercadopago'
import { createHmac, timingSafeEqual } from 'crypto'
import { env } from '../config/env.js'

const client = new MercadoPagoConfig({
  accessToken: env.MP_ACCESS_TOKEN,
  options: { timeout: 5000 },
})

export const mpPayment = new Payment(client)
export const mpPreApproval = new PreApproval(client)

/**
 * Estorno. Existe porque a arbitragem precisa devolver dinheiro ao cliente, e
 * até aqui o VIU só sabia receber: o único caminho de estorno era alguém abrir
 * o painel do Mercado Pago à mão, e o webhook `refunded` chegar depois.
 *
 * `total()` e não `create({ amount })`: devolver só a parte líquida do designer
 * deixaria a taxa da plataforma com o VIU numa transação que foi desfeita —
 * lucro sobre um trabalho que a arbitragem julgou não entregue.
 */
export const mpRefund = new PaymentRefund(client)

/**
 * Valida a assinatura do webhook do MercadoPago usando HMAC-SHA256.
 * Formato do header x-signature: ts=<timestamp>,v1=<hash>
 */
export function validateMpWebhookSignature(
  xSignature: string,
  xRequestId: string,
  dataId: string,
): boolean {
  // Sem segredo não há como distinguir uma notificação do MercadoPago de uma
  // forjada por quem descobriu a URL — e uma forjada marca fatura como paga.
  // Antes isto devolvia `true` "em dev", o que significava aceitar tudo em
  // qualquer ambiente onde a variável estivesse vazia. Recusar é a única
  // resposta honesta: com a cobrança desligada não há webhook legítimo para
  // receber, e com ela ligada a validação do env garante que o segredo existe.
  if (!env.MP_WEBHOOK_SECRET) return false

  const parts = Object.fromEntries(
    xSignature.split(',').map((part) => {
      const [k, v] = part.split('=')
      return [k?.trim() ?? '', v?.trim() ?? '']
    }),
  ) as Record<string, string>

  const ts = parts['ts']
  const v1 = parts['v1']
  if (!ts || !v1) return false

  /*
   * Frescor do ts: assinatura válida capturada não pode ser reapresentada
   * semanas depois. A retentativa legítima do MP assina de novo com ts novo,
   * então janela de 10 minutos não atrapalha retry — só replay. ts vem em
   * segundos; aceita milissegundos por defesa.
   */
  const tsNumero = Number(ts)
  if (!Number.isFinite(tsNumero) || tsNumero <= 0) return false
  const tsMs = tsNumero > 1e12 ? tsNumero : tsNumero * 1000
  if (Math.abs(Date.now() - tsMs) > 10 * 60 * 1000) return false

  const manifest = `id:${dataId};request-id:${xRequestId};ts:${ts};`
  const esperado = createHmac('sha256', env.MP_WEBHOOK_SECRET).update(manifest).digest()
  let fornecido: Buffer
  try {
    fornecido = Buffer.from(v1, 'hex')
  } catch {
    return false
  }
  // Comparação em tempo constante: `===` vaza quantos caracteres iniciais
  // estavam certos para quem mede o tempo de resposta.
  return fornecido.length === esperado.length && timingSafeEqual(fornecido, esperado)
}
