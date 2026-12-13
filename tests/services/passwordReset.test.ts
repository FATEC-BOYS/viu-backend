/**
 * Reset de senha: busca direta pelo hash (sem varredura bcrypt), consumo
 * atômico do token e nome escapado no HTML do e-mail.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHash } from 'crypto'

vi.mock('../../src/database/client.js', async () => {
  const { criarPrismaMock } = await import('../helpers/prismaMock.js')
  const mock = criarPrismaMock()
  return { default: mock, prisma: mock }
})

import prisma from '../../src/database/client.js'
import { PasswordResetService } from '../../src/services/passwordResetService.js'
import { escapeHtml } from '../../src/utils/html.js'

const db = prisma as any
const service = new PasswordResetService()

beforeEach(() => vi.clearAllMocks())

describe('resetPassword', () => {
  it('acha o token pelo hash SHA-256, sem listar candidatos', async () => {
    const raw = 'a'.repeat(64)
    const hash = createHash('sha256').update(raw).digest('hex')
    db.usuario.findFirst.mockResolvedValue({ id: 'u1' })
    db.usuario.updateMany.mockResolvedValue({ count: 1 })
    db.sessao.updateMany.mockResolvedValue({ count: 2 })

    await service.resetPassword(raw, 'NovaSenhaForte1!')

    expect(db.usuario.findMany).not.toHaveBeenCalled()
    expect(db.usuario.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ passwordResetToken: hash }),
      }),
    )
    // Sessões revogadas junto com a troca.
    expect(db.sessao.updateMany).toHaveBeenCalledWith({
      where: { usuarioId: 'u1', ativo: true },
      data: { ativo: false },
    })
  })

  it('token já consumido (count 0 no CAS) é recusado', async () => {
    db.usuario.findFirst.mockResolvedValue({ id: 'u1' })
    db.usuario.updateMany.mockResolvedValue({ count: 0 })

    await expect(service.resetPassword('b'.repeat(64), 'NovaSenhaForte1!')).rejects.toThrow(
      'Este link está expirado ou já foi usado. Peça um novo para redefinir sua senha.',
    )
  })

  it('token inexistente é recusado', async () => {
    db.usuario.findFirst.mockResolvedValue(null)
    await expect(service.resetPassword('c'.repeat(64), 'NovaSenhaForte1!')).rejects.toThrow(
      'Este link está expirado ou já foi usado. Peça um novo para redefinir sua senha.',
    )
  })
})

describe('escapeHtml (nome no e-mail)', () => {
  it('neutraliza HTML vindo do cadastro', () => {
    expect(escapeHtml('<a href="https://golpe.example">clique</a>')).toBe(
      '&lt;a href=&quot;https://golpe.example&quot;&gt;clique&lt;/a&gt;',
    )
  })
})
