import { FastifyError, FastifyReply, FastifyRequest } from 'fastify'
import { MAX_UPLOAD_BYTES } from '../config/uploadLimits.js'
import { contemCallbackMarketplace, urlSeguraParaLog } from '../utils/oauthLog.js'

/**
 * Handler global de erros — a última rede, para o que nenhum controller pegou.
 *
 * A regra de copy aqui é a mesma do resto da API: a mensagem que viaja é a
 * que a pessoa lê na tela. Erro NOSSO de domínio (4xx com frase escrita pelo
 * produto, `RecusaDeRegra` inclusive) viaja como está. Erro do FRAMEWORK não:
 * ele fala inglês e vocabulário de servidor ("Request body is too large",
 * "Unexpected token ... in JSON", código `FST_*`), e antes passava direto em
 * produção só por ser 4xx. 5xx nunca explica: detalhe de falha nossa é
 * assunto do log, onde a causa inteira já fica registrada.
 *
 * Stack não viaja nem em desenvolvimento: quem depura lê o log do servidor,
 * e resposta com stack é o tipo de coisa que um dia roda em produção por
 * engano de `NODE_ENV`.
 */
export function setupErrorHandler(app: any) {
  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    const oauth = contemCallbackMarketplace(request.url)
    app.log.error({
      error: oauth ? 'Erro no callback OAuth Mercado Pago' : error.message,
      stack: oauth ? undefined : error.stack,
      statusCode: error.statusCode,
      url: urlSeguraParaLog(request.url),
      method: request.method,
      ip: request.ip,
    })

    const statusCode = error.statusCode || 500
    const codigo = (error as any).code as string | undefined

    const mensagem =
      statusCode >= 500
        ? 'Algo deu errado do nosso lado. Tente de novo em alguns instantes.'
        : codigo === 'FST_REQ_FILE_TOO_LARGE' || codigo === 'FST_ERR_CTP_BODY_TOO_LARGE'
          ? `Arquivo muito grande. O máximo é ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB. Envie um arquivo menor.`
          : codigo?.startsWith('FST_')
            ? 'Confira os dados enviados e tente de novo.'
            : oauth ? 'Não foi possível conectar o Mercado Pago. Tente novamente.' : error.message || 'Confira os dados enviados e tente de novo.'

    return reply.status(statusCode).send({
      success: false,
      message: mensagem,
      statusCode,
    })
  })

  /*
   * Rota que não existe respondia o 404 padrão do Fastify, em inglês e com o
   * método e o caminho ecoados ("Route GET:/x not found"). Para quem clicou
   * num link velho, a frase útil é outra — e o caminho pedido não precisa
   * voltar para quem pediu.
   */
  app.setNotFoundHandler((_request: FastifyRequest, reply: FastifyReply) => {
    return reply.status(404).send({
      success: false,
      message: 'Não encontramos o que você procura. Confira o endereço e tente de novo.',
      statusCode: 404,
    })
  })
}

/**
 * Helper para sanitizar mensagens de erro antes de enviar ao cliente
 * Use esta função em blocos try-catch para garantir que erros sensíveis não vazem
 */
export function sanitizeErrorMessage(error: any, isProduction: boolean = process.env.NODE_ENV === 'production'): string {
  if (!isProduction) {
    return error.message || 'Erro desconhecido'
  }

  // Lista de padrões sensíveis que não devem ser expostos
  const sensitivePatterns = [
    /ECONNREFUSED/i,
    /ENOTFOUND/i,
    /connect ETIMEDOUT/i,
    /prisma/i,
    /database/i,
    /password/i,
    /token/i,
    /secret/i,
    /key/i,
    /\/home\//i,
    /\/usr\//i,
    /\/var\//i,
    /\.env/i,
    /node_modules/i,
  ]

  const message = error.message || ''

  // Se a mensagem contém informação sensível, retorna mensagem genérica
  for (const pattern of sensitivePatterns) {
    if (pattern.test(message)) {
      return 'Ocorreu um erro. Por favor, tente novamente mais tarde.'
    }
  }

  return message
}

/**
 * Wrapper para try-catch que automaticamente sanitiza erros
 * Exemplo de uso:
 *
 * await safeExecute(
 *   async () => {
 *     // código que pode lançar erro
 *   },
 *   reply,
 *   'Erro ao processar requisição'
 * )
 */
export async function safeExecute<T>(
  fn: () => Promise<T>,
  reply: FastifyReply,
  defaultMessage: string = 'Erro ao processar requisição',
  statusCode: number = 500,
): Promise<T | void> {
  try {
    return await fn()
  } catch (error: any) {
    const isProduction = process.env.NODE_ENV === 'production'
    const message = sanitizeErrorMessage(error, isProduction)

    return reply.status(statusCode).send({
      success: false,
      message: isProduction ? defaultMessage : message,
    })
  }
}
