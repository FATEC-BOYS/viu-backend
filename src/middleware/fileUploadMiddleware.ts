import { FastifyRequest, FastifyReply } from 'fastify'
import path from 'path'
// Limites e tipos vivem em config/uploadLimits para que middleware, plugin do
// multipart e a rota que informa o frontend leiam o mesmo número.
import {
  ALLOWED_MIME_TYPES,
  FILE_SIZE_LIMITS,
  MAX_UPLOAD_BYTES,
  limiteEfetivo,
} from '../config/uploadLimits.js'
import { erroInterno } from '../utils/erroInterno.js'

// Assinaturas de magic bytes para os tipos mais comuns
// Previne MIME spoofing: cliente declara image/jpeg mas envia outro tipo
const MAGIC_SIGNATURES: Record<string, string[]> = {
  'image/jpeg': ['ffd8ff'],
  'image/png': ['89504e47'],
  'image/gif': ['47494638'],
  'image/webp': ['52494646'],
  'application/pdf': ['25504446'],
  'audio/mpeg': ['494433', 'fffb', 'fff3', 'fff2'],
  'audio/wav': ['52494646'],
  'audio/ogg': ['4f676753'],
  'audio/webm': ['1a45dfa3'],
  'video/webm': ['1a45dfa3'],
}

function checkMagicBytes(buffer: Buffer, mimeType: string): boolean {
  const signatures = MAGIC_SIGNATURES[mimeType]
  if (!signatures) return true
  const hex = buffer.slice(0, 12).toString('hex')
  return signatures.some((sig) => hex.startsWith(sig))
}

export function sanitizeFilename(filename: string): string {
  const basename = path.basename(filename)
  const sanitized = basename.replace(/[^a-zA-Z0-9._-]/g, '_')
  const noDots = sanitized.replace(/\.{2,}/g, '.')
  const maxLength = 255
  if (noDots.length > maxLength) {
    const ext = path.extname(noDots)
    const name = path.basename(noDots, ext)
    return name.substring(0, maxLength - ext.length) + ext
  }
  return noDots
}

export function validateMimeType(mimeType: string, extension: string): boolean {
  const allowedExtensions = ALLOWED_MIME_TYPES[mimeType as keyof typeof ALLOWED_MIME_TYPES]
  if (!allowedExtensions) return false
  return (allowedExtensions as readonly string[]).includes(extension.toLowerCase())
}

export function getFileCategory(mimeType: string): keyof typeof FILE_SIZE_LIMITS {
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType.startsWith('video/')) return 'video'
  if (mimeType.startsWith('audio/')) return 'audio'
  return 'document'
}

const ROTULO_CATEGORIA: Record<keyof typeof FILE_SIZE_LIMITS, string> = {
  image: 'imagem',
  video: 'vídeo',
  audio: 'áudio',
  document: 'documento',
}

const MENSAGEM_FORMATO_NAO_ACEITO =
  'Este formato de arquivo não é aceito. Envie imagem (JPG, PNG, GIF ou WebP), ' +
  'vídeo (MP4, MOV, AVI ou WebM), áudio (MP3, WAV, WebM, OGG ou M4A) ou ' +
  'documento (PDF, DOC, DOCX, XLS, XLSX ou ZIP).'

const MENSAGEM_CONTEUDO_DIVERGENTE =
  'Este arquivo não parece ser do formato indicado pelo nome dele. ' +
  'Confira o arquivo e envie de novo.'

/**
 * Arquivo acima do teto do multipart nunca chega à checagem de tamanho: o
 * `toBuffer()` lança antes, e o `catch` transformava isso em 500 "Erro ao
 * validar arquivo" — justamente para o vídeo de 40 MB, que é o caso que
 * `uploadLimits` existe para explicar. 413 com o teto real e o próximo passo.
 */
function ehArquivoGrandeDemais(erro: any): boolean {
  return erro?.code === 'FST_REQ_FILE_TOO_LARGE' || erro?.statusCode === 413
}

function responderArquivoGrandeDemais(reply: FastifyReply) {
  return reply.status(413).send({
    message:
      `Arquivo muito grande. O máximo é ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB. ` +
      'Envie um arquivo menor.',
    success: false,
  })
}

export function validateFileSize(
  size: number,
  category: keyof typeof FILE_SIZE_LIMITS,
): boolean {
  return size <= limiteEfetivo(category)
}

export async function validateFileUpload(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const data = await request.file()
    if (!data) {
      return reply.status(400).send({ message: 'Escolha um arquivo para enviar.', success: false })
    }

    const mimeType = data.mimetype
    const extension = path.extname(data.filename)

    if (!validateMimeType(mimeType, extension)) {
      return reply.status(400).send({
        message: MENSAGEM_FORMATO_NAO_ACEITO,
        success: false,
        allowedTypes: Object.keys(ALLOWED_MIME_TYPES),
      })
    }

    const buffer = await data.toBuffer()
    const fileSize = buffer.length
    const category = getFileCategory(mimeType)

    if (!validateFileSize(fileSize, category)) {
      return reply.status(400).send({
        message: `Arquivo muito grande. O máximo para ${ROTULO_CATEGORIA[category]} é ${limiteEfetivo(category) / (1024 * 1024)} MB. Envie um arquivo menor.`,
        success: false,
      })
    }

    if (!checkMagicBytes(buffer, mimeType)) {
      return reply.status(400).send({
        message: MENSAGEM_CONTEUDO_DIVERGENTE,
        success: false,
      })
    }

    const sanitizedFilename = sanitizeFilename(data.filename)
    ;(request as any).fileData = {
      filename: sanitizedFilename,
      originalFilename: data.filename,
      mimetype: mimeType,
      buffer,
      size: fileSize,
      category,
    }
  } catch (error: any) {
    if (ehArquivoGrandeDemais(error)) return responderArquivoGrandeDemais(reply)
    return erroInterno(request, reply, error, 'Erro ao validar arquivo')
  }
}

export async function validateAudioUpload(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const data = await request.file()
    if (!data) {
      return reply
        .status(400)
        .send({ message: 'Grave ou escolha um áudio para enviar.', success: false })
    }

    const mimeType = data.mimetype
    if (!mimeType.startsWith('audio/')) {
      return reply.status(400).send({
        message: 'Este arquivo não é um áudio. Envie um arquivo de áudio.',
        success: false,
      })
    }

    const extension = path.extname(data.filename)
    if (!validateMimeType(mimeType, extension)) {
      return reply.status(400).send({
        message: 'Este formato de áudio não é aceito. Envie MP3, WAV, WebM, OGG ou M4A.',
        success: false,
        supportedFormats: ['.mp3', '.wav', '.webm', '.ogg', '.m4a'],
      })
    }

    // Captura campos do form ANTES de consumir o buffer (fields são parseados juntos)
    const fields = data.fields as Record<string, any> | undefined

    const buffer = await data.toBuffer()
    const fileSize = buffer.length
    const maxSize = limiteEfetivo('audio')

    if (fileSize > maxSize) {
      return reply.status(400).send({
        message: `Áudio muito grande. O máximo é ${maxSize / (1024 * 1024)} MB. Grave ou envie um áudio menor.`,
        success: false,
      })
    }

    if (!checkMagicBytes(buffer, mimeType)) {
      return reply.status(400).send({
        message: MENSAGEM_CONTEUDO_DIVERGENTE,
        success: false,
      })
    }

    const sanitizedFilename = sanitizeFilename(data.filename)
    ;(request as any).audioData = {
      filename: sanitizedFilename,
      originalFilename: data.filename,
      mimetype: mimeType,
      buffer,
      size: fileSize,
      // Campos do form armazenados aqui para o controller não precisar chamar request.file() novamente
      fields,
    }
  } catch (error: any) {
    if (ehArquivoGrandeDemais(error)) return responderArquivoGrandeDemais(reply)
    return erroInterno(request, reply, error, 'Erro ao validar arquivo de áudio')
  }
}

// Validates an arte version upload (new file for an existing arte).
// Simpler than validateArteUpload: no nome/projetoId fields required.
export async function validateArteVersaoUpload(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const data = await request.file()
    if (!data) {
      return reply.status(400).send({ message: 'Escolha um arquivo para enviar.', success: false })
    }

    const mimeType = data.mimetype
    const extension = path.extname(data.filename)

    if (!validateMimeType(mimeType, extension)) {
      return reply.status(400).send({
        message: MENSAGEM_FORMATO_NAO_ACEITO,
        success: false,
        allowedTypes: Object.keys(ALLOWED_MIME_TYPES),
      })
    }

    const fields = data.fields as Record<string, any> | undefined

    const buffer = await data.toBuffer()
    const fileSize = buffer.length
    const category = getFileCategory(mimeType)

    if (!validateFileSize(fileSize, category)) {
      return reply.status(400).send({
        message: `Arquivo muito grande. O máximo para ${ROTULO_CATEGORIA[category]} é ${limiteEfetivo(category) / (1024 * 1024)} MB. Envie um arquivo menor.`,
        success: false,
      })
    }

    if (!checkMagicBytes(buffer, mimeType)) {
      return reply.status(400).send({
        message: MENSAGEM_CONTEUDO_DIVERGENTE,
        success: false,
      })
    }

    (request as any).arteUploadData = {
      filename: sanitizeFilename(data.filename),
      mimetype: mimeType,
      buffer,
      size: fileSize,
      category,
      fields: {
        descricao: fields?.descricao?.value?.trim() || null,
        // String JSON crua ('["id1","id2"]'): quem interpreta é o controller,
        // com tolerância a JSON inválido. Sem repassar aqui, o campo morria
        // neste middleware e a marcação nunca chegava ao serviço.
        feedbackIds: fields?.feedbackIds?.value ?? null,
      },
    }
  } catch (erro) {
    if (ehArquivoGrandeDemais(erro)) return responderArquivoGrandeDemais(reply)
    return erroInterno(request, reply, erro, 'Erro ao validar arquivo da versão')
  }
}

export async function validateArteUpload(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    const data = await request.file()
    if (!data) {
      return reply.status(400).send({ message: 'Escolha um arquivo para enviar.', success: false })
    }

    const mimeType = data.mimetype
    const extension = path.extname(data.filename)

    if (!validateMimeType(mimeType, extension)) {
      return reply.status(400).send({
        message: MENSAGEM_FORMATO_NAO_ACEITO,
        success: false,
        allowedTypes: Object.keys(ALLOWED_MIME_TYPES),
      })
    }

    // Captura campos do form antes de consumir o buffer
    const fields = data.fields as Record<string, any>

    const buffer = await data.toBuffer()
    const fileSize = buffer.length
    const category = getFileCategory(mimeType)

    if (!validateFileSize(fileSize, category)) {
      return reply.status(400).send({
        message: `Arquivo muito grande. O máximo para ${ROTULO_CATEGORIA[category]} é ${limiteEfetivo(category) / (1024 * 1024)} MB. Envie um arquivo menor.`,
        success: false,
      })
    }

    if (!checkMagicBytes(buffer, mimeType)) {
      return reply.status(400).send({
        message: MENSAGEM_CONTEUDO_DIVERGENTE,
        success: false,
      })
    }

    const nome = fields.nome?.value?.trim()
    const projetoId = fields.projetoId?.value?.trim()
    if (!nome || !projetoId) {
      return reply.status(400).send({ message: 'Dê um nome à arte e escolha o projeto dela.', success: false })
    }

    (request as any).arteUploadData = {
      filename: sanitizeFilename(data.filename),
      mimetype: mimeType,
      buffer,
      size: fileSize,
      category,
      fields: {
        nome,
        descricao: fields.descricao?.value?.trim() || null,
        projetoId,
      },
    }
  } catch (erro) {
    if (ehArquivoGrandeDemais(erro)) return responderArquivoGrandeDemais(reply)
    return erroInterno(request, reply, erro, 'Erro ao validar arquivo da arte')
  }
}
