import { FastifyRequest, FastifyReply } from 'fastify'
import {
  getMinhaAssinatura,
  criarAssinatura,
  cancelarAssinatura,
  processarWebhookAssinatura,
} from '../services/assinaturaService.js'
import { validateMpWebhookSignature } from '../services/mercadoPagoService.js'
import { erroInterno } from '../utils/erroInterno.js'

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
    if (error.message.includes('já tem uma assinatura ativa')) {
      reply.status(409).send({ message: error.message, success: false })
      return
    }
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
    const body = request.body as any
    const xSignature = (request.headers['x-signature'] as string) ?? ''
    const xRequestId = (request.headers['x-request-id'] as string) ?? ''
    const dataId = body?.data?.id ?? body?.id ?? ''

    if (!validateMpWebhookSignature(xSignature, xRequestId, dataId)) {
      reply.status(401).send({ message: 'Assinatura inválida', success: false })
      return
    }

    if (body?.data?.id) {
      const externalId = xRequestId || `mp-preapproval-${dataId}`
      await processarWebhookAssinatura(externalId, String(body.data.id), body)
    }

    reply.status(200).send({ success: true })
  } catch (erro) {
    request.log.error({ err: erro }, 'Erro ao processar webhook')
    reply.status(500).send({ message: 'Erro ao processar webhook', success: false })
  }
}
