import { FastifyRequest, FastifyReply } from 'fastify'
import { ArteVersaoService } from '../services/arteVersaoService.js'
import { signPath } from '../utils/storage.js'
import prisma from '../database/client.js'
import { erroInterno } from '../utils/erroInterno.js'

const arteVersaoService = new ArteVersaoService()

/*
 * O campo multipart `feedbackIds` chega como string JSON ('["id1","id2"]').
 *
 * JSON inválido, ou JSON que não é lista de strings, vira lista vazia em vez
 * de erro: marcar feedback atendido é opcional e nunca pode derrubar o
 * upload da entrega. Quem confere se cada id é desta arte é o serviço.
 */
export function parseFeedbackIds(bruto: unknown): string[] {
  let valor: unknown = bruto
  if (typeof bruto === 'string') {
    if (!bruto.trim()) return []
    try {
      valor = JSON.parse(bruto)
    } catch {
      return []
    }
  }
  if (!Array.isArray(valor)) return []
  return valor.filter((id): id is string => typeof id === 'string' && id.length > 0)
}

export async function listarVersoes(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { id: arteId } = request.params as { id: string }
    const versoes = await arteVersaoService.listarVersoes(arteId)
    const versoesComUrl = await Promise.all(
      versoes.map(async (v: any) => ({
        ...v,
        arquivoUrl: await signPath(v.arquivo, 3600),
      })),
    )
    reply.send({ data: versoesComUrl, success: true })
  } catch (error: any) {
    if (error.message.includes('não encontrada')) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao listar versões')
  }
}

export async function getVersaoById(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { id: arteId, versaoId } = request.params as { id: string; versaoId: string }
    const versao = await arteVersaoService.getVersaoById(arteId, versaoId)
    const arquivoUrl = await signPath(versao.arquivo, 3600)
    reply.send({ data: { ...versao, arquivoUrl }, success: true })
  } catch (error: any) {
    if (error.message.includes('não encontrada') || error.message.includes('não encontrado')) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao buscar versão')
  }
}

export async function uploadNovaVersao(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { id: arteId } = request.params as { id: string }
    const usuario = (request as any).usuario
    const upload = (request as any).arteUploadData

    if (!upload) {
      reply.status(400).send({ message: 'Arquivo é obrigatório', success: false })
      return
    }

    // Authors and designers of the project can upload new versions
    if (usuario.tipo !== 'ADMIN') {
      const arte = await prisma.arte.findFirst({
        where: { id: arteId },
        select: { projeto: { select: { designerId: true, clienteId: true } } },
      })
      if (!arte || arte.projeto.designerId !== usuario.id) {
        reply.status(403).send({ message: 'Apenas o designer do projeto pode adicionar versões', success: false })
        return
      }
    }

    const descricao = upload.fields?.descricao ?? undefined
    const feedbackIds = parseFeedbackIds(upload.fields?.feedbackIds)

    const versao = await arteVersaoService.criarVersao({
      arteId,
      criadoPorId: usuario.id,
      buffer: upload.buffer,
      filename: upload.filename,
      mimetype: upload.mimetype,
      size: upload.size,
      descricao,
      feedbackIds,
    })

    reply.status(201).send({ message: 'Nova versão criada com sucesso', data: versao, success: true })
  } catch (error: any) {
    if (error.message.includes('não encontrada')) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao criar versão')
  }
}

export async function restaurarVersao(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { id: arteId, versaoId } = request.params as { id: string; versaoId: string }
    const usuario = (request as any).usuario

    if (usuario.tipo !== 'ADMIN') {
      const arte = await prisma.arte.findFirst({
        where: { id: arteId },
        select: { projeto: { select: { designerId: true } } },
      })
      if (!arte || arte.projeto.designerId !== usuario.id) {
        reply.status(403).send({ message: 'Apenas o designer do projeto pode restaurar versões', success: false })
        return
      }
    }

    const arte = await arteVersaoService.restaurarVersao(arteId, versaoId, usuario.id)
    reply.send({ message: 'Versão restaurada com sucesso', data: arte, success: true })
  } catch (error: any) {
    if (error.message.includes('não encontrada') || error.message.includes('não encontrado')) {
      reply.status(404).send({ message: error.message, success: false })
      return
    }
    erroInterno(request, reply, error, 'Erro ao restaurar versão')
  }
}
