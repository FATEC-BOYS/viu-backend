import prisma from '../database/client.js'
import type { Prisma } from '@prisma/client'

/**
 * Reivindicação de evento de webhook — idempotência sem perder evento.
 *
 * O desenho anterior criava o WebhookLog e, se o processamento falhasse,
 * marcava ERRO e respondia 200 assim mesmo (o controller respondia antes de
 * processar). A retentativa do Mercado Pago batia no unique do externalId e
 * era descartada como "duplicado": o evento morria ali, com a fatura paga no
 * gateway e PENDENTE aqui para sempre.
 *
 * Agora quem chama processa ANTES de responder 200, e a reivindicação sabe
 * distinguir os estados:
 * - PROCESSADO/IGNORADO: duplicado de verdade, ignora.
 * - ERRO: retentativa legítima, reivindica de novo (CAS pelo status).
 * - RECEBIDO recente: outra requisição está processando agora; lança
 *   WebhookEmProcessamentoError para o controller responder 500 e o
 *   provedor tentar de novo depois — responder 200 aqui apostaria que o
 *   outro processamento vai dar certo.
 * - RECEBIDO velho (>5 min): o processo que reivindicou morreu no meio;
 *   reivindica de novo.
 */
export class WebhookEmProcessamentoError extends Error {
  constructor(externalId: string) {
    super(`Webhook ${externalId} já está em processamento`)
    this.name = 'WebhookEmProcessamentoError'
  }
}

/** Evento válido mas que não deve mudar nada (ex.: valor divergente). */
export class WebhookIgnoradoError extends Error {
  constructor(motivo: string) {
    super(motivo)
    this.name = 'WebhookIgnoradoError'
  }
}

const RECEBIDO_VELHO_MS = 5 * 60 * 1000

export type Reivindicacao = 'reivindicado' | 'duplicado'

export async function reivindicarWebhook(
  externalId: string,
  tipo: string,
  payload: unknown,
): Promise<Reivindicacao> {
  try {
    await prisma.webhookLog.create({
      data: { externalId, tipo, payload: payload as Prisma.InputJsonValue, status: 'RECEBIDO' },
    })
    return 'reivindicado'
  } catch (err) {
    if ((err as { code?: string })?.code !== 'P2002') throw err
  }

  const existente = await prisma.webhookLog.findUnique({ where: { externalId } })
  if (!existente) throw new WebhookEmProcessamentoError(externalId)
  if (existente.status === 'PROCESSADO' || existente.status === 'IGNORADO') {
    return 'duplicado'
  }

  const velho = Date.now() - new Date(existente.criadoEm).getTime() > RECEBIDO_VELHO_MS
  if (existente.status === 'RECEBIDO' && !velho) {
    throw new WebhookEmProcessamentoError(externalId)
  }

  // CAS: só um reivindicante ganha a retentativa.
  const { count } = await prisma.webhookLog.updateMany({
    where: { externalId, status: existente.status, tentativas: existente.tentativas },
    data: { status: 'RECEBIDO', tentativas: { increment: 1 }, erro: null },
  })
  if (count === 0) throw new WebhookEmProcessamentoError(externalId)
  return 'reivindicado'
}

export async function concluirWebhook(externalId: string): Promise<void> {
  await prisma.webhookLog.update({
    where: { externalId },
    data: { status: 'PROCESSADO', processadoEm: new Date(), erro: null },
  })
}

export async function ignorarWebhook(externalId: string, motivo: string): Promise<void> {
  await prisma.webhookLog.update({
    where: { externalId },
    data: { status: 'IGNORADO', processadoEm: new Date(), erro: motivo },
  })
}

export async function falharWebhook(externalId: string, erro: unknown): Promise<void> {
  await prisma.webhookLog.update({
    where: { externalId },
    data: {
      status: 'ERRO',
      erro: String((erro as { message?: string })?.message ?? erro),
      tentativas: { increment: 1 },
    },
  })
}

/**
 * Roda o processamento sob a reivindicação. Erro comum propaga (controller
 * responde 500, provedor retenta, ERRO permite reivindicar de novo);
 * WebhookIgnoradoError vira IGNORADO e resolve — retentar não muda o fato.
 */
export async function processarWebhookComDedup(
  externalId: string,
  tipo: string,
  payload: unknown,
  processar: () => Promise<void>,
): Promise<'processado' | 'duplicado' | 'ignorado'> {
  const reivindicacao = await reivindicarWebhook(externalId, tipo, payload)
  if (reivindicacao === 'duplicado') return 'duplicado'
  try {
    await processar()
  } catch (erro) {
    if (erro instanceof WebhookIgnoradoError) {
      await ignorarWebhook(externalId, erro.message)
      return 'ignorado'
    }
    await falharWebhook(externalId, erro)
    throw erro
  }
  await concluirWebhook(externalId)
  return 'processado'
}
