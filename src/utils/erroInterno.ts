import type { FastifyReply, FastifyRequest } from 'fastify'
import { ehRecusaDeRegra } from './recusaDeRegra.js'

/**
 * Responde 500 e registra a causa — ou 409, quando o erro é uma recusa de
 * regra de negócio e não uma falha nossa.
 *
 * O padrão da casa era `catch { reply.status(500).send({ message: '...' }) }`.
 * Quando algo quebrava em produção, o log tinha só
 * `{"res":{"statusCode":500}}` e o motivo — R2 fora do ar, credencial errada,
 * banco recusando conexão — morria no catch. Cada investigação começava do
 * zero, adivinhando.
 *
 * A mensagem serve aos dois lados: é o que a pessoa lê e é o que identifica a
 * operação no log. O objeto do erro fica só no log, nunca na resposta —
 * `error.message` de um erro interno costuma carregar caminho de arquivo,
 * nome de tabela e trecho de query, que não são assunto de quem chamou a API.
 */
export function erroInterno(
  request: FastifyRequest,
  reply: FastifyReply,
  erro: unknown,
  mensagem: string,
): void {
  /**
   * A chave tem que ser `err`: `message` e `stack` de um `Error` não são
   * enumeráveis, e o Pino só aplica o serializador de erro nessa chave. Sob
   * qualquer outro nome — `erro`, que era a convenção daqui — o log sai
   * `"erro":{}` e a causa se perde exatamente como quando não havia log
   * nenhum. Erros de biblioteca (AWS, Prisma) enganam, porque têm campos
   * próprios enumeráveis e aparecem mesmo assim.
   */
  /*
   * Recusa de regra não é falha nossa: vai como 409, com a frase que o domínio
   * escreveu, e no log como `warn` — 500 em painel de erro significa "alguém
   * vai investigar", e aqui não há o que investigar.
   *
   * Está AQUI, e não em cada controller, porque este é o funil de todos os
   * `catch` que não reconhecem o erro: vale para projeto, arte, tarefa,
   * fatura, pagamento, saque e disputa de uma vez. Ver `recusaDeRegra.ts`.
   */
  if (ehRecusaDeRegra(erro)) {
    request.log.warn({ err: erro }, 'recusa de regra de negócio')
    reply.status(erro.statusCode).send({ message: erro.message, success: false })
    return
  }

  /*
   * O arquivo não chegou ao armazenamento (R2 fora, credencial errada,
   * bucket trocado) é indisponibilidade, não erro do arquivo de quem
   * enviou. Só a criação de arte separava este caso; nova versão, avatar e
   * áudio de feedback caíam no 500 genérico e a pessoa não sabia se devia
   * trocar o arquivo ou só tentar de novo. 503 com código, aqui no funil,
   * vale para todo upload de uma vez. A causa continua só no log.
   */
  if ((erro as { codigo?: unknown } | null)?.codigo === 'ARMAZENAMENTO_INDISPONIVEL') {
    request.log.error({ err: erro }, mensagem)
    reply.status(503).send({
      message:
        'O arquivo não chegou ao armazenamento. Tente de novo em instantes — ' +
        'se continuar, o problema é nosso, não do seu arquivo.',
      codigo: 'ARMAZENAMENTO_INDISPONIVEL',
      success: false,
    })
    return
  }

  request.log.error({ err: erro }, mensagem)
  reply.status(500).send({ message: mensagem, success: false })
}
