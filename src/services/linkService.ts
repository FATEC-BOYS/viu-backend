import { env } from '../config/env.js'
import { prisma } from '../database/client.js'
import { signPath } from '../utils/storage.js'
import { assinarAudioDeFeedback } from '../utils/audioDeFeedback.js'
import crypto from 'crypto'
import { licencaDoProjeto, licencaPublica } from './licencaService.js'

/**
 * Por que este link não abre — em código, não em prosa.
 *
 * O controller mapeava a resposta casando pedaços da MENSAGEM em português
 * ("expirado", "revogado", "Limite"). Texto de erro decide comportamento é o
 * mesmo defeito que o portão do contrato teve hoje cedo: mudar uma palavra
 * mudava o código HTTP. Aqui o motivo é o campo.
 */
export type MotivoLinkIndisponivel =
  | 'NAO_ENCONTRADO'
  | 'REVOGADO'
  | 'EXPIRADO'
  | 'LIMITE_ATINGIDO'
  | 'TIPO_NAO_SUPORTADO'

export class LinkIndisponivelError extends Error {
  constructor(
    readonly motivo: MotivoLinkIndisponivel,
    mensagem: string,
    /** Quando expirou — só existe em EXPIRADO, e é o que a tela mostra. */
    readonly expiraEm: Date | null = null,
  ) {
    super(mensagem)
    this.name = 'LinkIndisponivelError'
  }
}

export class LinkService {
  private generateToken(length = 24): string {
    return crypto.randomBytes(length).toString('hex')
  }

  async assertLinkOwnership(id: string, userId: string, isAdmin: boolean) {
    if (isAdmin) return
    const link = await prisma.linkCompartilhado.findUnique({
      where: { id },
      include: { arte: { include: { projeto: { select: { designerId: true, clienteId: true } } } } },
    })
    if (!link) throw new Error('Link não encontrado')
    const projeto = link.arte?.projeto
    if (!projeto || (projeto.designerId !== userId && projeto.clienteId !== userId)) {
      throw new Error('Acesso negado')
    }
  }

  async createSharedLink(data: {
    arteId: string
    expiraEm?: string
    somenteLeitura: boolean
    limiteTentativas?: number
  }, userId: string, isAdmin: boolean) {
    const arte = await prisma.arte.findUnique({
      where: { id: data.arteId },
      include: { projeto: { select: { designerId: true, clienteId: true } } },
    })
    if (!arte) throw new Error('Arte não encontrada')
    if (!isAdmin && arte.projeto.designerId !== userId && arte.projeto.clienteId !== userId) {
      throw new Error('Acesso negado')
    }

    const token = this.generateToken()
    return prisma.linkCompartilhado.create({
      data: {
        token,
        tipo: 'ARTE',
        arteId: data.arteId,
        criadorId: userId,
        expiraEm: data.expiraEm ? new Date(data.expiraEm) : null,
        somenteLeitura: data.somenteLeitura,
        limiteTentativas: data.limiteTentativas ?? null,
      },
    })
  }

  private assertLinkValid(link: {
    revogado: boolean
    expiraEm: Date | null
    limiteTentativas: number | null
    acessos: number
    tipo: string
    arteId: string | null
  }) {
    if (link.revogado) {
      throw new LinkIndisponivelError('REVOGADO', 'Este link foi revogado por quem compartilhou. Peça um novo para ver a arte.')
    }
    if (link.expiraEm && new Date(link.expiraEm) < new Date()) {
      throw new LinkIndisponivelError('EXPIRADO', 'Este link expirou. Peça um novo para ver a arte.', new Date(link.expiraEm))
    }
    if (link.limiteTentativas !== null && link.acessos >= link.limiteTentativas) {
      throw new LinkIndisponivelError('LIMITE_ATINGIDO', 'Este link atingiu o limite de acessos. Peça um novo para ver a arte.')
    }
    if (link.tipo !== 'ARTE' || !link.arteId) {
      throw new LinkIndisponivelError('TIPO_NAO_SUPORTADO', 'Este link não leva a uma arte. Confira o endereço ou peça um novo.')
    }
  }

  /**
   * Para onde o link leva, sem contar visita.
   *
   * `/l/<token>` — o endereço que vai no WhatsApp — só precisa do id da arte
   * para redirecionar ao viewer. Ele chamava `getPreviewByToken`, que monta a
   * resposta inteira (URL assinada, feedbacks, licença) e, de quebra, soma um
   * acesso. A página descartava tudo menos o id, e o acesso ficava contado por
   * uma tela que não mostrou nada a ninguém.
   *
   * Resultado: UMA abertura do cliente valia DOIS acessos — um aqui, outro no
   * viewer. Conferido no navegador. E isso corrói duas coisas de uma vez: o
   * número que o designer lê como "quantas vezes ele abriu", que é a única
   * prova de que o link chegou do outro lado; e `limiteTentativas`, que morre
   * na metade das aberturas combinadas.
   *
   * As mesmas recusas do preview (`assertLinkValid`), para que o motivo que
   * chega na tela continue idêntico. Diferente de `resolveArteIdFromToken`,
   * que recusa link somente-leitura por servir ao caminho de comentar: aqui
   * ler é justamente o que se vai fazer.
   */
  async destinoDoToken(token: string): Promise<{ arteId: string }> {
    const link = await prisma.linkCompartilhado.findUnique({ where: { token } })
    if (!link) throw new LinkIndisponivelError('NAO_ENCONTRADO', 'Este link não vale mais. Confira o endereço ou peça um novo.')
    this.assertLinkValid(link)
    return { arteId: link.arteId! }
  }

  async resolveArteIdFromToken(token: string): Promise<string> {
    const link = await prisma.linkCompartilhado.findUnique({ where: { token } })
    if (!link) throw new LinkIndisponivelError('NAO_ENCONTRADO', 'Este link não vale mais. Confira o endereço ou peça um novo.')
    this.assertLinkValid(link)
    if (link.somenteLeitura) throw new Error('somenteLeitura')
    return link.arteId!
  }

  /**
   * Quem o designer apontou como cliente da arte que este link abre.
   *
   * Vale para link só-leitura: a permissão do link governa comentário, e
   * entrar serve também para aprovar, que não depende dela.
   */
  async clienteDoToken(token: string) {
    const link = await prisma.linkCompartilhado.findUnique({
      where: { token },
      include: {
        arte: {
          select: {
            nome: true,
            projeto: {
              select: {
                cliente: {
                  select: {
                    id: true, nome: true, email: true, tipo: true,
                    ativo: true, excluidoEm: true, twoFactorEnabled: true,
                  },
                },
              },
            },
          },
        },
      },
    })
    if (!link) throw new LinkIndisponivelError('NAO_ENCONTRADO', 'Este link não vale mais. Confira o endereço ou peça um novo.')
    this.assertLinkValid(link)
    return { linkId: link.id, arteNome: link.arte!.nome, cliente: link.arte!.projeto.cliente }
  }

  async listLinks(userId: string, isAdmin: boolean) {
    const where = isAdmin ? {} : {
      arte: { projeto: { OR: [{ designerId: userId }, { clienteId: userId }] } },
    }
    return prisma.linkCompartilhado.findMany({
      where,
      orderBy: { criadoEm: 'desc' },
      include: {
        arte: {
          select: {
            id: true,
            nome: true,
            // telefone: o designer manda o link de revisão pelo WhatsApp a partir
            // da listagem. Sem ele aqui, redigita o número a cada envio mesmo
            // com o cadastro preenchido. Nome e telefone é o suficiente — o
            // resto do cadastro do cliente não tem o que fazer nesta rota.
            projeto: {
              select: { nome: true, cliente: { select: { nome: true, telefone: true } } },
            },
          },
        },
      },
    })
  }

  async updateLink(id: string, data: { expiraEm?: string | null; somenteLeitura?: boolean; limiteTentativas?: number | null }) {
    const link = await prisma.linkCompartilhado.findUnique({ where: { id } })
    if (!link) throw new Error('Link não encontrado')
    return prisma.linkCompartilhado.update({
      where: { id },
      data: {
        ...(data.somenteLeitura !== undefined && { somenteLeitura: data.somenteLeitura }),
        ...(data.expiraEm !== undefined && { expiraEm: data.expiraEm === null ? null : new Date(data.expiraEm) }),
        ...(data.limiteTentativas !== undefined && { limiteTentativas: data.limiteTentativas }),
      },
    })
  }

  async revokeLink(id: string) {
    const link = await prisma.linkCompartilhado.findUnique({ where: { id } })
    if (!link) throw new Error('Link não encontrado')
    return prisma.linkCompartilhado.update({ where: { id }, data: { revogado: true } })
  }

  async deleteLink(id: string) {
    const link = await prisma.linkCompartilhado.findUnique({ where: { id } })
    if (!link) throw new Error('Link não encontrado')
    await prisma.linkCompartilhado.delete({ where: { id } })
  }

  async listarVersoesPorToken(token: string) {
    const link = await prisma.linkCompartilhado.findUnique({ where: { token } })
    if (!link) throw new LinkIndisponivelError('NAO_ENCONTRADO', 'Este link não vale mais. Confira o endereço ou peça um novo.')
    this.assertLinkValid(link)
    const versoes = await prisma.arteVersao.findMany({
      where: { arteId: link.arteId! }, orderBy: { numero: 'desc' },
      select: { id: true, numero: true, tipo: true, arquivo: true, descricao: true, criadoEm: true },
    })
    return Promise.all(versoes.map(async ({ arquivo, ...v }) => ({ ...v, arquivoUrl: await signPath(arquivo) })))
  }

  async getPreviewByToken(token: string) {
    const link = await prisma.linkCompartilhado.findUnique({ where: { token } })
    if (!link) throw new LinkIndisponivelError('NAO_ENCONTRADO', 'Este link não vale mais. Confira o endereço ou peça um novo.')

    // O motivo viaja até a tela. Ver `LinkIndisponivelError`.
    this.assertLinkValid(link)

    // Increment access counter (fire-and-forget — counter failure never blocks the response)
    prisma.linkCompartilhado.update({
      where: { token },
      data: { acessos: { increment: 1 } },
    }).catch(() => {})

    /*
     * Select explícito, nunca a linha inteira: esta é a rota pública do link
     * encaminhável. O spread anterior devolvia autorId, projetoId e a chave
     * crua do bucket da arte, e nos feedbacks autorId/arteId/audioGerado —
     * ids internos e caminhos de storage para quem só tinha o link.
     */
    const arte = await prisma.arte.findUnique({
      where: { id: link.arteId! },
      select: {
        id: true,
        nome: true,
        descricao: true,
        arquivo: true,
        tipo: true,
        tamanho: true,
        versao: true,
        status: true,
        projetoId: true,
        criadoEm: true,
        atualizadoEm: true,
        projeto: { select: { id: true, nome: true } },
        autor: { select: { nome: true } },
      },
    })
    if (!arte) throw new Error('Arte não encontrada')

    const arquivo_url = await signPath(arte.arquivo)

    const feedbacks = await prisma.feedback.findMany({
      where: { arteId: arte.id, publico: true },
      orderBy: { criadoEm: 'desc' },
      select: {
        id: true,
        conteudo: true,
        tipo: true,
        versaoNumero: true,
        arquivo: true,
        posicaoX: true,
        posicaoY: true,
        transcricao: true,
        parentId: true,
        resolvidoEm: true,
        criadoEm: true,
        autor: { select: { nome: true } },
      },
    })

    const feedbacksComUrl = await Promise.all(
      feedbacks.map(async (fb: any) => {
        const {
          arquivo,
          autorId: _autorId,
          arteId: _arteId,
          audioGerado: _audioGerado,
          publico: _publico,
          resolvidoPor: _resolvidoPor,
          ...resto
        } = await assinarAudioDeFeedback(fb)
        return resto
      }),
    )

    // `previewUrl` é o nome que o frontend lê para a imagem da arte — mesma
    // convenção de arteController e aprovacaoController. Esta rota emitia só
    // `arquivo_url`, então o viewer caía no `?? arte.arquivo`, que é a chave
    // crua do bucket e não carrega em `<img>`: a arte aparecia em toda tela
    // logada e quebrava justamente no link público, que é para onde o cliente
    // vai. `arquivo_url` fica porque a tela de feedbacks ainda o consome.
    /*
     * A licença vai junto porque é aqui que ela importa: quem abre o link é
     * quem vai usar a peça, e a cláusula 7.1 diz que o uso só é licenciado
     * depois da quitação. Sem isto, o cliente baixa a arte sem nada informando
     * que ela ainda não é dele — e descobre depois, na discussão.
     */
    /*
     * Reduzida antes de sair: esta rota é o link público, e o link é
     * encaminhado. `licencaPublica` responde "dá para usar esta peça?" sem
     * contar a data da quitação nem que houve estorno — ver o porquê em
     * `licencaService`.
     */
    const licenca = env.FINANCEIRO_APENAS_ADMIN ? null : licencaPublica(await licencaDoProjeto(arte.projetoId))

    return {
      somenteLeitura: link.somenteLeitura,
      acessos: link.acessos + 1,
      // Sem `arquivo` cru: quem abre o link usa a URL assinada.
      arte: (() => {
        const { arquivo, autorId: _autorId, ...resto } = arte as any
        return { ...resto, arquivo_url, previewUrl: arquivo_url }
      })(),
      licenca,
      feedbacks: feedbacksComUrl,
    }
  }
}
