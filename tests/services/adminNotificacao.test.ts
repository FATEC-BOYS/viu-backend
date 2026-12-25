/**
 * Aviso de novo cadastro para a ADM: só sai com ADMIN_NOTIFICATION_EMAIL
 * configurado, e falha do Resend vira erro para quem chamou logar — nunca
 * silêncio, nunca cadastro recusado (o controller trata como
 * fire-and-forget; ver novoCadastroAdminController.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: sendMock }
  },
}))

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const mock = criarPrismaMock()
  return { default: mock, prisma: mock }
})

import prisma from '../../src/database/client.js'
import { env } from '../../src/config/env.js'
import { notificarAdminNovoCadastro, notificarAdminNovoChamado } from '../../src/services/adminNotificacaoService.js'

const db = prisma as any
const envMutavel = env as any

const NOVO = {
  nome: 'Maria <b>Teste</b>',
  email: 'maria@exemplo.com',
  tipo: 'DESIGNER',
  criadoEm: new Date('2026-12-24T17:11:00.000Z'),
}

beforeEach(() => {
  vi.clearAllMocks()
  sendMock.mockResolvedValue({ data: { id: 'email-1' }, error: null })
  db.usuario.count.mockResolvedValue(42)
  envMutavel.ADMIN_NOTIFICATION_EMAIL = 'adm@exemplo.com'
  envMutavel.RESEND_API_KEY = 're_teste'
})

afterEach(() => {
  envMutavel.ADMIN_NOTIFICATION_EMAIL = undefined
  envMutavel.RESEND_API_KEY = undefined
})

describe('notificarAdminNovoCadastro', () => {
  it('envia para a ADM com nome, e-mail, perfil, horário de São Paulo e total', async () => {
    await notificarAdminNovoCadastro(NOVO)

    expect(sendMock).toHaveBeenCalledTimes(1)
    const email = sendMock.mock.calls[0][0]
    expect(email.to).toBe('adm@exemplo.com')
    expect(email.from).toBe(env.EMAIL_FROM)
    expect(email.subject).toBe('Novo cadastro no VIU ♡')
    // Nome escapado no HTML, cru no texto.
    expect(email.html).toContain('Maria &lt;b&gt;Teste&lt;/b&gt;')
    expect(email.html).not.toContain('Maria <b>Teste</b>')
    expect(email.text).toContain('Nome: Maria <b>Teste</b>')
    expect(email.text).toContain('E-mail: maria@exemplo.com')
    expect(email.text).toContain('Perfil: Designer')
    // 17:11 UTC = 14:11 em America/Sao_Paulo.
    expect(email.text).toContain('24/12/2026, 14:11')
    expect(email.text).toContain('Total de contas: 42')
  })

  it('sem ADMIN_NOTIFICATION_EMAIL não envia nada nem conta usuários', async () => {
    envMutavel.ADMIN_NOTIFICATION_EMAIL = undefined

    await notificarAdminNovoCadastro(NOVO)

    expect(sendMock).not.toHaveBeenCalled()
    expect(db.usuario.count).not.toHaveBeenCalled()
  })

  it('erro devolvido pelo Resend vira exceção para o log de quem chamou', async () => {
    sendMock.mockResolvedValue({
      data: null,
      error: { message: 'domain is not verified' },
    })

    await expect(notificarAdminNovoCadastro(NOVO)).rejects.toThrow('domain is not verified')
  })

  it('Resend lançando também propaga', async () => {
    sendMock.mockRejectedValue(new Error('rede caiu'))

    await expect(notificarAdminNovoCadastro(NOVO)).rejects.toThrow('rede caiu')
  })

  it('falha na contagem não impede o aviso', async () => {
    db.usuario.count.mockRejectedValue(new Error('banco piscou'))

    await notificarAdminNovoCadastro(NOVO)

    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(sendMock.mock.calls[0][0].text).not.toContain('Total de contas')
  })
})

describe('notificarAdminNovoChamado', () => {
  const CHAMADO = { id: 'cchamado', assunto: 'Link <b>não abre</b>', nome: 'Maria', tipo: 'CLIENTE' }

  it('leva o assunto escapado e o caminho até o chamado', async () => {
    await notificarAdminNovoChamado(CHAMADO)
    const email = sendMock.mock.calls[0][0]
    expect(email.to).toBe('adm@exemplo.com')
    expect(email.html).toContain('Link &lt;b&gt;não abre&lt;/b&gt;')
    expect(email.html).toContain(`${env.FRONTEND_URL}/admin/suporte/cchamado`)
    expect(email.text).toContain('Maria (Cliente)')
  })

  it('não envia sem ADMIN_NOTIFICATION_EMAIL', async () => {
    envMutavel.ADMIN_NOTIFICATION_EMAIL = undefined
    await notificarAdminNovoChamado(CHAMADO)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('recusa do Resend vira erro para quem chamou logar', async () => {
    sendMock.mockResolvedValue({ data: null, error: { message: 'domínio não verificado' } })
    await expect(notificarAdminNovoChamado(CHAMADO)).rejects.toThrow('domínio não verificado')
  })
})
