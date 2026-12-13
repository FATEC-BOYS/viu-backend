import { FastifyRequest, FastifyReply } from 'fastify'
import { processarWebhookAsync, listarPagamentos } from '../services/pagamentoService.js'
import { validateMpWebhookSignature } from '../services/mercadoPagoService.js'

export async function webhookPagamentoHandler(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const body = request.body as any
  const xSignature = (request.headers['x-signature'] as string) ?? ''
  const xRequestId = (request.headers['x-request-id'] as string) ?? ''
  const dataId = body?.data?.id ?? body?.id ?? ''

  if (!validateMpWebhookSignature(xSignature, xRequestId, dataId)) {
    reply.status(401).send({ message: 'Assinatura inválida', success: false })
    return
  }

  /*
   * Processa antes de responder. Era o contrário — 200 imediato e
   * processamento em setImmediate — e qualquer falha transitória perdia o
   * evento: o MP, com o 200 na mão, não retentava, e a retentativa manual
   * batia na dedup do WebhookLog. Agora falha vira 500, o MP retenta, e o
   * log em ERRO permite reprocessar o mesmo externalId. Duplicado de
   * verdade continua 200 sem reprocessar.
   */
  try {
    if (body?.type === 'payment' && body?.data?.id) {
      const externalId = xRequestId || `mp-payment-${dataId}`
      await processarWebhookAsync(externalId, 'payment', String(body.data.id), body)
    }
    reply.status(200).send({ success: true })
  } catch (erro) {
    request.log.error({ err: erro }, 'Falha ao processar webhook de pagamento')
    reply.status(500).send({ message: 'Erro ao processar webhook', success: false })
  }
}

export async function listarPagamentosHandler(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const pagamentos = await listarPagamentos(usuario.id)
    reply.send({ data: pagamentos, success: true })
  } catch (erro) {
    request.log.error({ err: erro }, 'Erro ao buscar pagamentos')
    reply.status(500).send({ message: 'Erro ao buscar pagamentos', success: false })
  }
}
