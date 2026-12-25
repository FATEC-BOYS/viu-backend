import type { FastifyReply, FastifyRequest } from 'fastify'
import {
  chamadoService,
  type AbrirChamadoInput,
  type ListarChamadosParams,
  type Pessoa,
} from '../services/chamadoService.js'
import type { StatusChamado } from '../types/enums.js'
import { erroInterno } from '../utils/erroInterno.js'

const pessoaDe = (request: FastifyRequest) => (request as FastifyRequest & { usuario: Pessoa }).usuario
const idDe = (request: FastifyRequest) => (request.params as { id: string }).id

function pagination({ page, limit }: ListarChamadosParams, total: number) {
  return { page, limit, total, pages: Math.ceil(total / limit) }
}

export async function abrirChamado(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const chamado = await chamadoService.abrir(pessoaDe(request), request.body as AbrirChamadoInput)
    reply.status(201).send({ data: chamado, success: true })
  } catch (erro) {
    erroInterno(request, reply, erro, 'Erro ao abrir chamado')
  }
}

export async function listarMeusChamados(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const params = request.query as ListarChamadosParams
    const { chamados, total } = await chamadoService.listarDaPessoa(pessoaDe(request).id, params)
    reply.send({ data: chamados, pagination: pagination(params, total), success: true })
  } catch (erro) {
    erroInterno(request, reply, erro, 'Erro ao listar chamados')
  }
}

export async function obterChamado(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    reply.send({ data: await chamadoService.obter(idDe(request), pessoaDe(request)), success: true })
  } catch (erro) {
    erroInterno(request, reply, erro, 'Erro ao buscar chamado')
  }
}

export async function responderChamado(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { mensagem } = request.body as { mensagem: string }
    const chamado = await chamadoService.responder(idDe(request), pessoaDe(request), mensagem)
    reply.status(201).send({ data: chamado, success: true })
  } catch (erro) {
    erroInterno(request, reply, erro, 'Erro ao responder chamado')
  }
}

export async function listarChamadosDoSuporte(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const params = request.query as ListarChamadosParams
    const { chamados, total, porStatus } = await chamadoService.listarParaSuporte(params)
    reply.send({ data: chamados, porStatus, pagination: pagination(params, total), success: true })
  } catch (erro) {
    erroInterno(request, reply, erro, 'Erro ao listar chamados do suporte')
  }
}

export async function mudarStatusDoChamado(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    const { status } = request.body as { status: StatusChamado }
    reply.send({ data: await chamadoService.mudarStatus(idDe(request), pessoaDe(request), status), success: true })
  } catch (erro) {
    erroInterno(request, reply, erro, 'Erro ao atualizar chamado')
  }
}
