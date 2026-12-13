import { vi, describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'

/**
 * Primeira entrega (onboarding): cliente + projeto numa chamada só.
 *
 * O que estes testes travam é o contrato com a tela e as guardas herdadas dos
 * dois endpoints que ela substitui — e-mail verificado e teto de projetos de
 * `POST /projetos`, balde de criação de clientes de `POST /clientes` — além da
 * regra de reutilização: só quem já está na carteira deste designer. E-mail
 * que existe fora dela é 409 `EMAIL_EM_USO` sem dado da outra conta.
 */

// ── Mocks (hoisted before any import) ───────────────────────────────────────

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const mock = criarPrismaMock()
  return { default: mock, prisma: mock }
})

vi.mock('../../src/services/notificacaoService.js', async () => {
  const { criarNotificacaoMock } = await import('../helpers/notificacaoMock.js')
  return criarNotificacaoMock()
})

// E-mail verificado LIGADO nesta suíte: é uma das guardas do contrato, e com
// a flag desligada (padrão do setup) o caso "sem e-mail verificado" não
// exercitaria nada. O resto do env é o real.
vi.mock('../../src/config/env.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/config/env.js')>()
  return {
    ...original,
    env: { ...original.env, EXIGIR_EMAIL_VERIFICADO: true },
  }
})

// Convite e aviso são efeitos colaterais já cobertos nos fluxos deles; aqui
// só importa que são disparados (ou não) nos casos certos.
const efeitos = vi.hoisted(() => ({
  criarConvite: vi.fn(async () => 'token-do-convite'),
  sendAvisoDeContaCriadaPorTerceiro: vi.fn(async () => undefined),
}))

vi.mock('../../src/services/conviteService.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/services/conviteService.js')>()
  return { ...original, criarConvite: efeitos.criarConvite }
})

vi.mock('../../src/services/emailVerificationService.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/services/emailVerificationService.js')>()
  return {
    ...original,
    sendAvisoDeContaCriadaPorTerceiro: efeitos.sendAvisoDeContaCriadaPorTerceiro,
  }
})

// ── Imports (after mocks) ───────────────────────────────────────────────────

import prisma from '../../src/database/client.js'
import { buildServer } from '../../src/index.js'
import { limparHistoricoDeRegistro } from '../../src/middleware/registroLimiteMiddleware.js'
import { makeToken, DESIGNER, CLIENTE, ORIGIN } from '../helpers/token.js'

const db = prisma as any

const SESSION = { id: 'csession000000001' }
const CLIENTE_NOVO = { id: 'cclientenovo000001', nome: 'Maria Souza', email: 'maria@exemplo.com' }
const PROJETO = {
  id: 'cprojeto000000001',
  nome: 'Logo da Maria',
  descricao: 'Identidade visual',
  status: 'RASCUNHO',
  orcamento: null,
  prazo: null,
  designerId: DESIGNER.id,
  clienteId: CLIENTE_NOVO.id,
  equipeId: null,
  designer: { id: DESIGNER.id, nome: DESIGNER.nome, email: DESIGNER.email, avatar: null },
  cliente: { ...CLIENTE_NOVO, avatar: null },
  equipe: null,
  criadoEm: new Date(),
  atualizadoEm: new Date(),
}

const BODY = {
  projeto: { nome: 'Logo da Maria', descricao: 'Identidade visual' },
  cliente: { nome: 'Maria Souza', email: 'Maria@Exemplo.com' },
}

describe('POST /projetos/primeira-entrega', () => {
  let app: FastifyInstance
  let emailVerificado = true
  // Quem já tem conta com o e-mail do corpo (null = ninguém).
  let contaExistente: any = null

  beforeAll(async () => {
    app = await buildServer()
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    limparHistoricoDeRegistro()
    emailVerificado = true
    contaExistente = null

    db.sessao.findFirst.mockResolvedValue(SESSION)
    // Sem assinatura e sem plano gratuito no mock: teto de plano não bloqueia
    // (o bloqueio em si é coberto em 01-criar-projeto e no middleware).
    db.assinatura.findFirst.mockResolvedValue(null)
    db.plano.findFirst.mockResolvedValue(null)

    // usuario.findUnique atende três perguntas: e-mail verificado do designer
    // (where.id) e a busca do cliente pelo e-mail canônico (where.email).
    db.usuario.findUnique.mockImplementation(async ({ where }: any) => {
      if (where?.id === DESIGNER.id) return { emailVerificado }
      if (where?.email) return contaExistente
      return null
    })
    db.usuario.findFirst.mockResolvedValue(null)
    db.usuario.create.mockResolvedValue(CLIENTE_NOVO)
    db.vinculoCliente.findUnique.mockResolvedValue(null)
    db.vinculoCliente.upsert.mockResolvedValue({})
    db.projeto.findFirst.mockResolvedValue(null)
    db.projeto.create.mockResolvedValue(PROJETO)
  })

  async function chamar(body: unknown = BODY, token?: string) {
    return app.inject({
      method: 'POST',
      url: '/projetos/primeira-entrega',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...ORIGIN,
      },
      payload: body as any,
    })
  }

  it('cria cliente e projeto na mesma chamada → 201 com o contrato', async () => {
    const res = await chamar(BODY, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(201)
    const body = res.json()
    expect(body.success).toBe(true)
    expect(body.data.clienteReutilizado).toBe(false)
    expect(body.data.cliente).toEqual(CLIENTE_NOVO)
    // Mesmo shape de POST /projetos, incluindo os formatados.
    expect(body.data.projeto.id).toBe(PROJETO.id)
    expect(body.data.projeto.status).toBe('RASCUNHO')
    expect(body.data.projeto).toHaveProperty('orcamentoFormatado')
    expect(body.data.projeto).toHaveProperty('prazoFormatado')

    // Cliente nasce CLIENTE, com e-mail canônico e senha que ninguém escolheu.
    const [criacaoCliente] = db.usuario.create.mock.calls[0] as [any]
    expect(criacaoCliente.data.tipo).toBe('CLIENTE')
    expect(criacaoCliente.data.email).toBe('maria@exemplo.com')
    expect(criacaoCliente.data.senha).toEqual(expect.any(String))
    expect(criacaoCliente.data.senha).not.toBe('')

    const [criacaoProjeto] = db.projeto.create.mock.calls[0] as [any]
    expect(criacaoProjeto.data).toMatchObject({
      nome: 'Logo da Maria',
      descricao: 'Identidade visual',
      designerId: DESIGNER.id,
      clienteId: CLIENTE_NOVO.id,
      status: 'RASCUNHO',
    })
    expect(db.vinculoCliente.upsert).toHaveBeenCalledOnce()
    // Conta nova é avisada e o convite do projeto é disparado.
    expect(efeitos.sendAvisoDeContaCriadaPorTerceiro).toHaveBeenCalledOnce()
    expect(efeitos.criarConvite).toHaveBeenCalledWith(PROJETO.id, CLIENTE_NOVO.id, DESIGNER.id)
  })

  it('reutiliza cliente que já está na carteira, sem duplicar nem avisar de novo', async () => {
    contaExistente = {
      id: CLIENTE.id,
      nome: 'Nome da Conta',
      email: 'maria@exemplo.com',
      tipo: 'CLIENTE',
      ativo: true,
      excluidoEm: null,
    }
    db.vinculoCliente.findUnique.mockResolvedValue({ rompidoEm: null })
    db.projeto.create.mockResolvedValue({ ...PROJETO, clienteId: CLIENTE.id })

    const res = await chamar(BODY, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(201)
    const body = res.json()
    expect(body.data.clienteReutilizado).toBe(true)
    // O nome é o da conta, não o do formulário.
    expect(body.data.cliente).toEqual({
      id: CLIENTE.id,
      nome: 'Nome da Conta',
      email: 'maria@exemplo.com',
    })
    expect(db.usuario.create).not.toHaveBeenCalled()
    expect(efeitos.sendAvisoDeContaCriadaPorTerceiro).not.toHaveBeenCalled()
    expect(efeitos.criarConvite).toHaveBeenCalledOnce()
  })

  it('reutiliza quem já tem projeto com o designer, mesmo sem linha de vínculo', async () => {
    contaExistente = {
      id: CLIENTE.id,
      nome: CLIENTE.nome,
      email: 'maria@exemplo.com',
      tipo: 'CLIENTE',
      ativo: true,
      excluidoEm: null,
    }
    db.projeto.findFirst.mockResolvedValue({ id: 'cprojetoantigo0001' })

    const res = await chamar(BODY, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(201)
    expect(res.json().data.clienteReutilizado).toBe(true)
    expect(db.usuario.create).not.toHaveBeenCalled()
  })

  it('e-mail de conta fora da carteira → 409 EMAIL_EM_USO, sem criar nada', async () => {
    contaExistente = {
      id: 'coutraconta0000001',
      nome: 'Outra Pessoa',
      email: 'maria@exemplo.com',
      tipo: 'CLIENTE',
      ativo: true,
      excluidoEm: null,
    }

    const res = await chamar(BODY, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(409)
    const body = res.json()
    expect(body.codigo).toBe('EMAIL_EM_USO')
    expect(body.message).toMatch(/carteira/)
    // Nada da outra conta vaza na resposta.
    expect(JSON.stringify(body)).not.toContain('Outra Pessoa')
    expect(JSON.stringify(body)).not.toContain('coutraconta0000001')
    expect(db.usuario.create).not.toHaveBeenCalled()
    expect(db.projeto.create).not.toHaveBeenCalled()
  })

  it('e-mail de outro papel (designer) também é 409, mesmo com vínculo', async () => {
    contaExistente = {
      id: 'coutrodesigner00001',
      nome: 'Outro Designer',
      email: 'maria@exemplo.com',
      tipo: 'DESIGNER',
      ativo: true,
      excluidoEm: null,
    }
    db.vinculoCliente.findUnique.mockResolvedValue({ rompidoEm: null })

    const res = await chamar(BODY, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(409)
    expect(res.json().codigo).toBe('EMAIL_EM_USO')
    expect(db.projeto.create).not.toHaveBeenCalled()
  })

  it('vínculo rompido não é reativado em silêncio → 409 com o caminho de volta', async () => {
    contaExistente = {
      id: CLIENTE.id,
      nome: CLIENTE.nome,
      email: 'maria@exemplo.com',
      tipo: 'CLIENTE',
      ativo: true,
      excluidoEm: null,
    }
    db.vinculoCliente.findUnique.mockResolvedValue({ rompidoEm: new Date() })

    const res = await chamar(BODY, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(409)
    expect(res.json().codigo).toBe('EMAIL_EM_USO')
    expect(res.json().message).toMatch(/restaure o vínculo/i)
    expect(db.projeto.create).not.toHaveBeenCalled()
  })

  it('o próprio e-mail do designer → 409, ninguém é cliente de si mesmo', async () => {
    contaExistente = {
      id: DESIGNER.id,
      nome: DESIGNER.nome,
      email: 'maria@exemplo.com',
      tipo: 'DESIGNER',
      ativo: true,
      excluidoEm: null,
    }

    const res = await chamar(BODY, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(409)
    expect(res.json().codigo).toBe('EMAIL_EM_USO')
    expect(db.projeto.create).not.toHaveBeenCalled()
  })

  it('validação: nome curto e e-mail inválido → 400 com mensagens em pt-BR', async () => {
    const res = await chamar(
      { projeto: { nome: 'X' }, cliente: { nome: 'M', email: 'não-é-email' } },
      await makeToken(DESIGNER),
    )

    expect(res.statusCode).toBe(400)
    const mensagens = res.json().errors.map((e: any) => e.message).join(' ')
    expect(mensagens).toMatch(/Nome do projeto/)
    expect(mensagens).toMatch(/E-mail inválido/)
    expect(db.usuario.create).not.toHaveBeenCalled()
    expect(db.projeto.create).not.toHaveBeenCalled()
  })

  it('validação: corpo vazio → 400 sem inglês do Zod', async () => {
    const res = await chamar({}, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(400)
    const mensagens = res.json().errors.map((e: any) => e.message).join(' ')
    expect(mensagens).not.toMatch(/Required|Invalid/)
    expect(mensagens).toMatch(/obrigatório/)
  })

  it('sem autenticação → 401', async () => {
    const res = await chamar(BODY)

    expect(res.statusCode).toBe(401)
    expect(db.projeto.create).not.toHaveBeenCalled()
  })

  it('sem e-mail verificado → 403 EMAIL_NAO_VERIFICADO', async () => {
    emailVerificado = false

    const res = await chamar(BODY, await makeToken(DESIGNER))

    expect(res.statusCode).toBe(403)
    expect(res.json().codigo).toBe('EMAIL_NAO_VERIFICADO')
    expect(db.usuario.create).not.toHaveBeenCalled()
    expect(db.projeto.create).not.toHaveBeenCalled()
  })

  it('cliente chamando a rota → 403, a entrega é do designer', async () => {
    // A sessão devolve o papel pelo token (mock sem usuário na linha).
    db.usuario.findUnique.mockImplementation(async ({ where }: any) =>
      where?.id ? { emailVerificado: true } : null,
    )

    const res = await chamar(BODY, await makeToken(CLIENTE))

    expect(res.statusCode).toBe(403)
    expect(db.projeto.create).not.toHaveBeenCalled()
  })
})
