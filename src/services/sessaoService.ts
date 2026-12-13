import prisma from '../database/client.js'
import { hashTokenDeSessao } from '../utils/tokenHash.js'

export interface ListSessoesParams {
  usuarioId: string
  currentToken?: string
  ativo?: string | boolean
}

export class SessaoService {
  async listSessoes({ usuarioId, currentToken, ativo }: ListSessoesParams) {
    let ativoFilter: boolean | undefined
    if (ativo !== undefined) {
      if (typeof ativo === 'string') ativoFilter = ativo === 'true'
      else ativoFilter = ativo
    }
    const where: any = {
      usuarioId,
      ...(ativoFilter !== undefined && { ativo: ativoFilter }),
    }
    const sessoes = await prisma.sessao.findMany({
      where,
      orderBy: { criadoEm: 'desc' },
      select: { id: true, ativo: true, expiresAt: true, criadoEm: true, tokenHash: true },
    })

    return sessoes.map(({ tokenHash, ...s }) => ({
      ...s,
      isCurrent: currentToken ? tokenHash === hashTokenDeSessao(currentToken) : false,
    }))
  }

  async getSessaoById(id: string) {
    // Select explícito: `include: { usuario: true }` trazia a linha inteira
    // do usuário, hash de senha e segredo TOTP inclusos, para um controller
    // que só precisa saber de quem é a sessão.
    return prisma.sessao.findUnique({
      where: { id },
      select: {
        id: true,
        usuarioId: true,
        tokenHash: true,
        ativo: true,
        expiresAt: true,
        criadoEm: true,
      },
    })
  }

  async revokeSessao(id: string) {
    const existing = await prisma.sessao.findUnique({ where: { id } })
    if (!existing) throw new Error('Sessão não encontrada')
    return prisma.sessao.update({ where: { id }, data: { ativo: false } })
  }

  async revokeOtherSessoes(usuarioId: string, currentToken: string) {
    return prisma.sessao.updateMany({
      where: { usuarioId, ativo: true, NOT: { tokenHash: hashTokenDeSessao(currentToken) } },
      data: { ativo: false },
    })
  }
}
