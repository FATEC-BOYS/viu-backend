/**
 * O aviso para a ADM é fire-and-forget no cadastro: se o Resend cair, a
 * conta nasce do mesmo jeito (201) e a falha vai para o log.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const estado = vi.hoisted(() => ({
  notificar: null as any,
  criar: null as any,
}))

vi.mock('../../src/database/client.js', () => {
  const mock = { vinculoCliente: { upsert: vi.fn() } }
  return { default: mock, prisma: mock }
})

vi.mock('../../src/services/usuarioService.js', () => ({
  UsuarioService: class {
    createUsuario(...args: any[]) { return estado.criar(...args) }
  },
}))

vi.mock('../../src/services/termosPlataformaService.js', () => ({
  registrarAceiteTermos: vi.fn(),
}))

vi.mock('../../src/services/assinaturaService.js', () => ({
  assinarPlanoGratuito: vi.fn().mockResolvedValue({ id: 'assinatura-1' }),
}))

vi.mock('../../src/services/emailVerificationService.js', () => ({
  sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
  sendAvisoDeContaCriadaPorTerceiro: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../src/services/adminNotificacaoService.js', () => ({
  notificarAdminNovoCadastro: (...args: any[]) => estado.notificar(...args),
}))

vi.mock('../../src/utils/storage.js', () => ({ uploadFile: vi.fn() }))
vi.mock('../../src/services/auditLogService.js', () => ({
  auditLogService: { logSuccess: vi.fn().mockResolvedValue(undefined) },
}))

import { createUsuario } from '../../src/controllers/usuarioController.js'

function montarRequestReply() {
  const request: any = {
    body: { nome: 'Maria', email: 'maria@exemplo.com', senha: 'SenhaForte1!', tipo: 'DESIGNER' },
    ip: '127.0.0.1',
    headers: {},
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  }
  const reply: any = {
    statusCode: 200,
    payload: undefined,
    status(codigo: number) {
      this.statusCode = codigo
      return this
    },
    send(payload: unknown) {
      this.payload = payload
      return this
    },
  }
  return { request, reply }
}

beforeEach(() => {
  vi.clearAllMocks()
  estado.criar = vi.fn().mockResolvedValue({
    id: 'u1',
    nome: 'Maria',
    email: 'maria@exemplo.com',
    tipo: 'DESIGNER',
    criadoEm: new Date(),
  })
})

describe('createUsuario + aviso para a ADM', () => {
  it('avisa a ADM do novo cadastro', async () => {
    estado.notificar = vi.fn().mockResolvedValue(undefined)
    const { request, reply } = montarRequestReply()

    await createUsuario(request, reply)

    expect(reply.statusCode).toBe(201)
    expect(estado.notificar).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'u1', email: 'maria@exemplo.com', tipo: 'DESIGNER' }),
    )
  })

  it('cadastro sucede mesmo se o aviso falhar, e a falha vai para o log', async () => {
    estado.notificar = vi.fn().mockRejectedValue(new Error('Resend fora do ar'))
    const { request, reply } = montarRequestReply()

    await createUsuario(request, reply)
    // O .catch é assíncrono; deixa a microtask rodar.
    await new Promise((resolve) => setImmediate(resolve))

    expect(reply.statusCode).toBe(201)
    expect(reply.payload.success).toBe(true)
    expect(request.log.error).toHaveBeenCalledWith(
      expect.objectContaining({ usuarioId: 'u1' }),
      'Falha ao avisar a ADM do novo cadastro',
    )
  })
})
