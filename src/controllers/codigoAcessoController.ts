import { FastifyReply, FastifyRequest } from 'fastify'
import { LinkIndisponivelError } from '../services/linkService.js'
import {
  AcessoNegadoError,
  enviarCodigo,
  entrarComCodigo,
  type MotivoAcessoNegado,
} from '../services/codigoAcessoService.js'
import { definirCookiesDeSessao } from '../utils/authCookies.js'
import { comFlagFinanceiro } from '../middleware/financeiroMiddleware.js'
import { erroInterno } from '../utils/erroInterno.js'

/*
 * Nenhum destes é 401: para o cliente HTTP do front, 401 é "sessão expirada" —
 * ele tentaria renovar uma sessão que nunca existiu e mandaria para o login.
 */
const STATUS: Record<MotivoAcessoNegado, number> = {
  CODIGO_INVALIDO: 400,
  EXIGE_LOGIN: 409,
  CONTA_INDISPONIVEL: 409,
  MUITOS_CODIGOS: 409,
  EMAIL_INDISPONIVEL: 502,
}

function recusar(request: FastifyRequest, reply: FastifyReply, erro: unknown): void {
  if (erro instanceof AcessoNegadoError) {
    reply.status(STATUS[erro.codigo]).send({ message: erro.message, codigo: erro.codigo, success: false })
    return
  }
  if (erro instanceof LinkIndisponivelError) {
    reply.status(410).send({ message: erro.message, motivo: erro.motivo, success: false })
    return
  }
  erroInterno(request, reply, erro, 'Erro ao entrar com código')
}

export async function enviarCodigoHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { token } = request.params as { token: string }
    reply.send({ data: await enviarCodigo(token), success: true })
  } catch (erro) {
    recusar(request, reply, erro)
  }
}

export async function entrarComCodigoHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { token: tokenDoLink } = request.params as { token: string }
    const { codigo } = request.body as { codigo: string }
    const { token, refreshToken, expiresAt, refreshExpiresAt, usuario } =
      await entrarComCodigo(tokenDoLink, codigo)

    definirCookiesDeSessao(reply, { token, refreshToken }, { expiresAt, refreshExpiresAt })
    // Sem token no corpo, como no login: só o cookie HttpOnly carrega a sessão.
    reply.send({ data: { usuario: comFlagFinanceiro(usuario) }, success: true })
  } catch (erro) {
    recusar(request, reply, erro)
  }
}
