import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const mock = criarPrismaMock()
  return { default: mock, prisma: mock }
})
vi.mock('../../src/utils/storage.js', () => ({
  signPath: vi.fn(async () => null),
  assinarAvatar: vi.fn(async () => null),
}))

import { prisma } from '../../src/database/client.js'
import {
  enviarCodigo,
  entrarComCodigo,
  mascararEmail,
  REGRAS_CODIGO,
} from '../../src/services/codigoAcessoService.js'

const db = prisma as any
const TOKEN = 'tok-da-arte'

const CLIENTE = {
  id: 'ccliente0000000001',
  nome: 'Marina',
  email: 'marina@exemplo.com',
  tipo: 'CLIENTE',
  ativo: true,
  excluidoEm: null,
  twoFactorEnabled: false,
}

function comLink(cliente: Record<string, unknown> = {}, link: Record<string, unknown> = {}) {
  db.linkCompartilhado.findUnique.mockResolvedValue({
    id: 'clink1',
    token: TOKEN,
    tipo: 'ARTE',
    arteId: 'carte1',
    revogado: false,
    expiraEm: null,
    limiteTentativas: null,
    acessos: 1,
    somenteLeitura: true,
    arte: { nome: 'Capa', projeto: { cliente: { ...CLIENTE, ...cliente } } },
    ...link,
  })
}

/** Pede um código e devolve o que "chegou no e-mail" (sem Resend, vai ao console). */
async function pedirELer(): Promise<{ codigo: string; codigoHash: string }> {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  await enviarCodigo(TOKEN)
  const linha = String(log.mock.calls.at(-1)?.[0] ?? '')
  const { codigoHash } = db.codigoAcesso.create.mock.calls.at(-1)[0].data
  return { codigo: linha.match(/(\d{6})$/)![1], codigoHash }
}

beforeEach(() => {
  vi.clearAllMocks()
  comLink()
  db.codigoAcesso.findMany.mockResolvedValue([])
  db.codigoAcesso.create.mockResolvedValue({ id: 'ccod1' })
  db.codigoAcesso.updateMany.mockResolvedValue({ count: 1 })
  db.codigoAcesso.findFirst.mockResolvedValue(null)
  db.usuario.findUnique.mockResolvedValue({ ...CLIENTE, avatar: null, emailVerificado: true })
})
afterEach(() => vi.restoreAllMocks())

describe('pedir o código', () => {
  it('manda para o e-mail que o designer cadastrou e devolve só a máscara', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const r = await enviarCodigo(TOKEN)

    expect(String(log.mock.calls[0][0])).toContain(CLIENTE.email)
    expect(r.email).toBe('m•••@exemplo.com')
    expect(JSON.stringify(r)).not.toContain('marina')
  })

  it('não guarda o código em claro', async () => {
    const { codigo, codigoHash } = await pedirELer()
    expect(codigoHash).not.toContain(codigo)
    expect(codigoHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('funciona em link só-leitura — aprovar não depende da permissão do link', async () => {
    comLink({}, { somenteLeitura: true })
    await expect(enviarCodigo(TOKEN)).resolves.toMatchObject({ email: expect.any(String) })
  })

  it('segundo toque em seguida não manda outro e-mail nem mata o primeiro código', async () => {
    db.codigoAcesso.findMany.mockResolvedValue([
      { linkId: 'clink1', criadoEm: new Date(Date.now() - 5000), encerradoEm: null, expiraEm: new Date() },
    ])
    const r = await enviarCodigo(TOKEN)
    expect(db.codigoAcesso.create).not.toHaveBeenCalled()
    expect(r.reenviarEmSegundos).toBeGreaterThan(50)
  })

  it('para depois do teto por hora: o link circula e não pode encher a caixa de ninguém', async () => {
    db.codigoAcesso.findMany.mockResolvedValue(
      Array.from({ length: REGRAS_CODIGO.maxPorHora }, (_, i) => ({
        linkId: 'clink1',
        criadoEm: new Date(Date.now() - (i + 2) * 60_000),
        encerradoEm: new Date(),
        expiraEm: new Date(),
      })),
    )
    await expect(enviarCodigo(TOKEN)).rejects.toMatchObject({ codigo: 'MUITOS_CODIGOS' })
    expect(db.codigoAcesso.create).not.toHaveBeenCalled()
  })

  it.each([
    ['conta de designer', { tipo: 'DESIGNER' }],
    ['conta de admin', { tipo: 'ADMIN' }],
    ['conta com 2FA', { twoFactorEnabled: true }],
  ])('%s não entra por código', async (_nome, mudanca) => {
    comLink(mudanca)
    await expect(enviarCodigo(TOKEN)).rejects.toMatchObject({ codigo: 'EXIGE_LOGIN' })
    await expect(entrarComCodigo(TOKEN, '123456')).rejects.toMatchObject({ codigo: 'EXIGE_LOGIN' })
  })

  it('conta desativada não recebe código', async () => {
    comLink({ ativo: false })
    await expect(enviarCodigo(TOKEN)).rejects.toMatchObject({ codigo: 'CONTA_INDISPONIVEL' })
  })

  it('link revogado não envia nada', async () => {
    comLink({}, { revogado: true })
    await expect(enviarCodigo(TOKEN)).rejects.toMatchObject({ motivo: 'REVOGADO' })
  })
})

describe('entrar com o código', () => {
  it('o código certo abre a sessão do cliente do projeto e confirma o e-mail', async () => {
    const { codigo, codigoHash } = await pedirELer()
    db.codigoAcesso.findFirst.mockResolvedValue({ id: 'ccod1', codigoHash })

    const r = await entrarComCodigo(TOKEN, codigo)

    expect(r.usuario.id).toBe(CLIENTE.id)
    expect(db.sessao.create).toHaveBeenCalledTimes(1)
    expect(db.usuario.updateMany.mock.calls[0][0].data.emailVerificado).toBe(true)
  })

  it('código errado não abre sessão, e a tentativa já foi contada', async () => {
    const { codigo, codigoHash } = await pedirELer()
    db.codigoAcesso.findFirst.mockResolvedValue({ id: 'ccod1', codigoHash })
    db.codigoAcesso.updateMany.mockClear()

    const errado = codigo === '000000' ? '000001' : '000000'
    await expect(entrarComCodigo(TOKEN, errado)).rejects.toMatchObject({ codigo: 'CODIGO_INVALIDO' })

    expect(db.codigoAcesso.updateMany.mock.calls[0][0].data).toEqual({ tentativas: { increment: 1 } })
    expect(db.sessao.create).not.toHaveBeenCalled()
  })

  it('esgotadas as tentativas, nem o código certo entra', async () => {
    const { codigo, codigoHash } = await pedirELer()
    db.codigoAcesso.findFirst.mockResolvedValue({ id: 'ccod1', codigoHash })
    db.codigoAcesso.updateMany.mockResolvedValue({ count: 0 })
    await expect(entrarComCodigo(TOKEN, codigo)).rejects.toMatchObject({ codigo: 'CODIGO_INVALIDO' })
    expect(db.sessao.create).not.toHaveBeenCalled()
  })

  it('o mesmo código em duas abas abre uma sessão só', async () => {
    const { codigo, codigoHash } = await pedirELer()
    db.codigoAcesso.findFirst.mockResolvedValue({ id: 'ccod1', codigoHash })
    // Conta a tentativa, mas perde a corrida para encerrar o código.
    db.codigoAcesso.updateMany.mockReset()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    await expect(entrarComCodigo(TOKEN, codigo)).rejects.toMatchObject({ codigo: 'CODIGO_INVALIDO' })
    expect(db.sessao.create).not.toHaveBeenCalled()
  })

  it('código de um link não serve em outro', async () => {
    const { codigo, codigoHash } = await pedirELer()
    comLink({}, { id: 'clink2' })
    db.codigoAcesso.findFirst.mockResolvedValue({ id: 'ccod1', codigoHash })
    await expect(entrarComCodigo(TOKEN, codigo)).rejects.toMatchObject({ codigo: 'CODIGO_INVALIDO' })
  })
})

it('a máscara mostra só a primeira letra e o domínio', () => {
  expect(mascararEmail('ana.souza@loja.com.br')).toBe('a•••@loja.com.br')
  expect(mascararEmail('sem-arroba')).toBe('•••')
})
