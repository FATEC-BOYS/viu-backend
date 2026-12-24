import { FastifyRequest, FastifyReply } from 'fastify'
import {
  getMinhaAssinatura,
  criarAssinatura,
  cancelarAssinatura,
  processarWebhookAssinatura,
} from '../services/assinaturaService.js'
import { validateMpWebhookSignature } from '../services/mercadoPagoService.js'
import { erroInterno } from '../utils/erroInterno.js'
import { processarWebhookComDedup, WebhookIgnoradoError } from '../services/webhookLogService.js'

export async function getMinhaAssinaturaHandler(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const assinatura = await getMinhaAssinatura(usuario.id)
    reply.send({ data: assinatura, success: true })
  } catch (erro) {
    request.log.error({ err: erro }, 'Erro ao buscar assinatura')
    reply.status(500).send({ message: 'Erro ao buscar assinatura', success: false })
  }
}

export async function criarAssinaturaHandler(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { planoId } = request.body as { planoId: string }
    const result = await criarAssinatura(usuario.id, planoId, usuario.email)
    reply.status(201).send({ data: result, success: true })
  } catch (error: any) {
    /*
     * Recusa de regra (já assina plano pago, checkout pendente) sai como
     * 409 com a frase do serviço, via `erroInterno` — é essa frase que a
     * tela de planos mostra, em vez de um toast genérico. Antes o 409
     * dependia de a mensagem conter um trecho exato; frase nova caía no
     * 500 e o motivo morria no caminho.
     */
    if (error.message.includes('não encontrado') || error.message.includes('inativo')) {
      reply.status(400).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao criar assinatura')
  }
}

export async function cancelarAssinaturaHandler(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const usuario = (request as any).usuario
    const { id } = request.params as { id: string }
    await cancelarAssinatura(id, usuario.id)
    reply.send({ message: 'Assinatura cancelada com sucesso', success: true })
  } catch (error: any) {
    if (error.message.includes('não encontrada') || error.message.includes('não pertence')) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    if (error.message.includes('Acesso negado')) {
      reply.status(403).send({ message: error.message, success: false })
      return
    }
    if (error.message.includes('não pode ser cancelada')) {
      // Recusa de regra, não falha nossa: sem este ramo ela caía no 500.
      reply.status(409).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao cancelar assinatura')
  }
}

export async function webhookAssinaturaHandler(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const body = request.body as {
      type?: unknown
      data?: { id?: unknown }
    } | null
    const xSignature = request.headers['x-signature']
    const xRequestId = request.headers['x-request-id']
    const rawId = body?.data?.id
    const dataId = typeof rawId === 'string' || (typeof rawId === 'number' && Number.isSafeInteger(rawId))
      ? String(rawId)
      : ''

    // O ID do evento e o tipo não substituem o ID do recurso assinado.
    // Exigir request-id evita deduplicar atualizações diferentes pelo mesmo
    // recurso. A assinatura continua validada antes de qualquer operação.
    if (typeof xSignature !== 'string' || typeof xRequestId !== 'string' || !xRequestId || !dataId ||
      !validateMpWebhookSignature(xSignature, xRequestId, dataId)) {
      reply.status(401).send({ message: 'Assinatura inválida', success: false })
      return
    }

    if (typeof body?.type !== 'string' || !body.type) {
      reply.status(400).send({ message: 'Tipo de notificação inválido', success: false })
      return
    }

    switch (body.type) {
      case 'subscription_preapproval':
      case 'preapproval':
        await processarWebhookAssinatura(xRequestId, dataId, body)
        break
      case 'subscription_preapproval_plan':
        // O VIU cria assinaturas sem plano associado no Mercado Pago.
        // Notificações do catálogo do gateway não alteram os planos locais.
        await processarWebhookComDedup(xRequestId, body.type, body, async () => {
          throw new WebhookIgnoradoError('Plano externo não sincronizado com o catálogo do VIU')
        })
        break
      default:
        // Uma cobrança recorrente (subscription_authorized_payment) usa
        // /authorized_payments/{id}, não /preapproval/{id}. Enquanto não há
        // reconciliação própria, mantenha o evento em ERRO para retentativa.
        // Nunca confirme processamento de dinheiro que não foi conciliado.
        await processarWebhookComDedup(xRequestId, body.type, body, async () => {
          throw new Error(`Tópico ${body.type} sem tratamento nesta rota`)
        })
    }

    reply.status(200).send({ success: true })
  } catch (erro) {
    request.log.error({ err: erro }, 'Erro ao processar webhook')
    reply.status(500).send({ message: 'Erro ao processar webhook', success: false })
  }
}
