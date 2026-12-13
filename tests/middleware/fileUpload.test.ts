import { describe, it, expect, vi } from 'vitest'
import { validateFileUpload } from '../../src/middleware/fileUploadMiddleware.js'

/**
 * Arquivo acima do teto do multipart (25 MB) nunca chega à checagem de
 * tamanho do middleware: o `toBuffer()` lança antes. Sem tradução, o catch
 * respondia 500 "Erro ao validar arquivo" — justamente para o vídeo grande,
 * que é o caso que `config/uploadLimits` existe para explicar.
 */

function resposta() {
  const reply: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      reply.statusCode = code
      return reply
    },
    send(data: any) {
      reply.body = data
      return reply
    },
  }
  return reply
}

function pedidoComArquivo(data: any) {
  return {
    file: vi.fn(async () => data),
    log: { error: vi.fn(), warn: vi.fn() },
  } as any
}

describe('validateFileUpload', () => {
  it('arquivo acima do teto do multipart é 413 com o limite, não 500', async () => {
    const erro: any = new Error('request file too large')
    erro.code = 'FST_REQ_FILE_TOO_LARGE'
    erro.statusCode = 413
    const request = pedidoComArquivo({
      filename: 'video.mp4',
      mimetype: 'video/mp4',
      toBuffer: vi.fn(async () => {
        throw erro
      }),
    })
    const reply = resposta()

    await validateFileUpload(request, reply)

    expect(reply.statusCode).toBe(413)
    expect(reply.body.message).toMatch(/máximo é 25 MB/)
    expect(reply.body.message).toMatch(/arquivo menor/)
  })

  it('formato não aceito diz quais formatos servem', async () => {
    const request = pedidoComArquivo({
      filename: 'desenho.svg',
      mimetype: 'image/svg+xml',
      toBuffer: vi.fn(async () => Buffer.from('<svg/>')),
    })
    const reply = resposta()

    await validateFileUpload(request, reply)

    expect(reply.statusCode).toBe(400)
    expect(reply.body.message).toMatch(/formato de arquivo não é aceito/)
    expect(reply.body.message).toMatch(/JPG, PNG/)
  })

  it('imagem acima de 10 MB diz o teto da categoria em português', async () => {
    const request = pedidoComArquivo({
      filename: 'foto.jpg',
      mimetype: 'image/jpeg',
      toBuffer: vi.fn(async () => Buffer.alloc(11 * 1024 * 1024)),
    })
    const reply = resposta()

    await validateFileUpload(request, reply)

    expect(reply.statusCode).toBe(400)
    expect(reply.body.message).toBe(
      'Arquivo muito grande. O máximo para imagem é 10 MB. Envie um arquivo menor.',
    )
  })
})
