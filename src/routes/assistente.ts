import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Publico } from '../assistente/guia.js'
import { authenticate } from '../middleware/authMiddleware.js'
import { requireRole } from '../middleware/authorizationMiddleware.js'
import { validateBody } from '../middleware/validationMiddleware.js'
import { PerguntaAoAssistenteSchema } from '../schemas/validation.js'
import {
  assistenteAtivo,
  AssistenteIndisponivelError,
  responderAjuda,
  type MensagemDaConversa,
} from '../services/assistenteService.js'
import { erroInterno } from '../utils/erroInterno.js'

type Autenticada = FastifyRequest & { usuario: { id: string; tipo: Publico } }

const STATUS = { DESLIGADO: 404, LIMITE: 429, FALHA: 503 } as const

async function perguntar(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const { usuario } = request as Autenticada
  const { mensagens } = request.body as { mensagens: MensagemDaConversa[] }
  try {
    const data = await responderAjuda(usuario.id, usuario.tipo, mensagens)
    // Sem o texto: o que a pessoa escreveu não é guardado, nem no log.
    request.log.info({ destino: data.destino, oferecerChamado: data.oferecerChamado }, 'assistente respondeu')
    reply.send({ data, success: true })
  } catch (erro) {
    if (!(erro instanceof AssistenteIndisponivelError)) {
      erroInterno(request, reply, erro, 'Erro ao responder a ajuda')
      return
    }
    if (erro.codigo === 'FALHA') {
      // Só nome e status: o erro do provedor pode devolver a pergunta inteira.
      const causa = erro.cause as { name?: string; status?: number } | undefined
      request.log.warn({ causa: causa?.name, status: causa?.status }, 'assistente indisponível')
    }
    reply.status(STATUS[erro.codigo]).send({ message: erro.message, codigo: `ASSISTENTE_${erro.codigo}`, success: false })
  }
}

export async function assistenteRoutes(fastify: FastifyInstance) {
  // ADMIN fica de fora: é quem responde os chamados, e o guia não fala com ele.
  const preHandler = [authenticate, requireRole('DESIGNER', 'CLIENTE')]

  fastify.get('/assistente', { preHandler }, async () => ({ data: { ativo: assistenteAtivo() }, success: true }))

  fastify.post('/assistente/mensagens', {
    preHandler: [...preHandler, validateBody(PerguntaAoAssistenteSchema)],
  }, perguntar)
}
