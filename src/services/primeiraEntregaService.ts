import { randomBytes } from 'crypto'
import bcrypt from 'bcryptjs'
import prisma from '../database/client.js'
import { normalizarEmail } from '../utils/email.js'
import { formatCurrency, formatDate } from '../utils/formatters.js'

/**
 * Primeira entrega: cliente + projeto numa transação só.
 *
 * O onboarding fazia duas chamadas — `POST /clientes` e depois
 * `POST /projetos` — e o meio do caminho era um estado real do produto:
 * cliente cadastrado sem projeto (porque a segunda chamada falhou, ou a
 * pessoa fechou a aba), e projeto recusado porque o cliente "já existe".
 * Aqui ou nascem os dois, ou não nasce nenhum.
 *
 * A reutilização é mais estreita que a de `POST /clientes` de propósito.
 * Lá, apontar uma conta existente é o trabalho da rota e o vínculo nasce do
 * apontamento. Aqui o projeto nasce junto — então só reutiliza quem JÁ está
 * na carteira deste designer (vínculo ativo ou projeto em comum). E-mail que
 * existe fora da carteira responde 409 `EMAIL_EM_USO` sem dizer de quem é a
 * conta, qual o papel dela ou se está ativa: a resposta confirma o mínimo
 * que o designer precisa para corrigir o endereço, e nada além disso.
 */
export class EmailEmUsoPrimeiraEntregaError extends Error {
  readonly codigo = 'EMAIL_EM_USO'
  constructor(mensagem: string) {
    super(mensagem)
    this.name = 'EmailEmUsoPrimeiraEntregaError'
  }
}

const MENSAGEM_EMAIL_EM_USO =
  'Este e-mail já tem conta no VIU, mas não está na sua carteira de clientes. ' +
  'Confira o endereço ou use outro e-mail para este cliente.'

// Mesmo select de designer/cliente/equipe de `ProjetoService.createProjeto`:
// a resposta daqui tem que ter o shape da de `POST /projetos`, porque a tela
// que recebe uma é a mesma que recebe a outra.
const PROJETO_INCLUDE = {
  designer: { select: { id: true, nome: true, email: true, avatar: true } },
  cliente: { select: { id: true, nome: true, email: true, avatar: true } },
  equipe: { select: { id: true, nome: true, slug: true } },
} as const

export interface PrimeiraEntregaDados {
  projeto: { nome: string; descricao?: string | null }
  cliente: { nome: string; email: string }
}

export async function criarPrimeiraEntrega(
  designerId: string,
  dados: PrimeiraEntregaDados,
) {
  const email = normalizarEmail(dados.cliente.email)

  return prisma.$transaction(async (tx) => {
    /*
     * Busca pelo e-mail canônico e, se não achar, insensitive — conta antiga
     * gravada com maiúsculas continua sendo a mesma pessoa (ver
     * `buscarUsuarioPorEmail`). Dentro da transação: ler fora e criar dentro
     * reabriria a corrida que a transação existe para fechar. A corrida que
     * sobra — duas criações simultâneas do mesmo e-mail — quem decide é o
     * índice único, traduzido no `catch` do create abaixo.
     */
    const select = {
      id: true, nome: true, email: true, tipo: true, ativo: true, excluidoEm: true,
    } as const
    const existente =
      (await tx.usuario.findUnique({ where: { email }, select })) ??
      (await tx.usuario.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        select,
      }))

    let cliente: { id: string; nome: string; email: string }
    let clienteReutilizado = false

    if (existente) {
      if (existente.id === designerId) {
        throw new EmailEmUsoPrimeiraEntregaError(
          'Você não pode ser o cliente do próprio projeto. Informe o e-mail do cliente.',
        )
      }

      const vinculo = await tx.vinculoCliente.findUnique({
        where: { designerId_clienteId: { designerId, clienteId: existente.id } },
        select: { rompidoEm: true },
      })

      if (vinculo?.rompidoEm) {
        // Romper foi uma decisão deste designer; reutilizar em silêncio a
        // desfaria sem ele pedir. O caminho de volta é explícito, como em
        // `POST /clientes`, que também não reativa vínculo rompido.
        throw new EmailEmUsoPrimeiraEntregaError(
          'Este cliente saiu da sua carteira. Restaure o vínculo na carteira ' +
            'antes de criar um projeto para ele, ou use outro e-mail.',
        )
      }

      // O laço é implícito e nasce do primeiro projeto em comum (ver o model
      // VinculoCliente): quem já tem projeto com este designer está na
      // carteira mesmo sem linha de vínculo.
      const projetoEmComum = vinculo
        ? null
        : await tx.projeto.findFirst({
            where: { designerId, clienteId: existente.id },
            select: { id: true },
          })

      const podeReutilizar =
        existente.tipo === 'CLIENTE' &&
        existente.ativo &&
        !existente.excluidoEm &&
        (vinculo !== null || projetoEmComum !== null)

      if (!podeReutilizar) {
        throw new EmailEmUsoPrimeiraEntregaError(MENSAGEM_EMAIL_EM_USO)
      }

      // O nome de quem já tem conta é dela, não do formulário — mesma regra
      // de `resolverCliente`.
      cliente = { id: existente.id, nome: existente.nome, email: existente.email }
      clienteReutilizado = true
    } else {
      /*
       * Conta sem senha escolhida por terceiro, como em `POST /clientes`: a
       * temporária é sorteada aqui e ninguém a conhece; a entrada da pessoa
       * é o aviso por e-mail + "esqueci minha senha".
       */
      const senhaHash = await bcrypt.hash(
        `Viu@${randomBytes(18).toString('base64url')}`,
        10,
      )
      try {
        cliente = await tx.usuario.create({
          data: { email, senha: senhaHash, nome: dados.cliente.nome, tipo: 'CLIENTE' },
          select: { id: true, nome: true, email: true },
        })
      } catch (erro) {
        // Corrida perdida para outra criação do mesmo e-mail: o índice único
        // decidiu, e quem perde recebe o mesmo 409 — não um 500.
        if ((erro as { code?: string })?.code === 'P2002') {
          throw new EmailEmUsoPrimeiraEntregaError(MENSAGEM_EMAIL_EM_USO)
        }
        throw erro
      }
    }

    // A carteira existe mesmo antes do primeiro projeto ser aceito. `update`
    // vazio: vínculo rompido já foi recusado acima, e reativar continua
    // sendo ação explícita.
    await tx.vinculoCliente.upsert({
      where: { designerId_clienteId: { designerId, clienteId: cliente.id } },
      create: { designerId, clienteId: cliente.id },
      update: {},
    })

    // RASCUNHO, como todo projeto de não-admin: vira EM_ANDAMENTO quando o
    // cliente aceita o convite que o controller dispara.
    const projeto = await tx.projeto.create({
      data: {
        nome: dados.projeto.nome,
        descricao: dados.projeto.descricao ?? null,
        designerId,
        clienteId: cliente.id,
        status: 'RASCUNHO',
      },
      include: PROJETO_INCLUDE,
    })

    return {
      projeto: {
        ...projeto,
        orcamentoFormatado: projeto.orcamento
          ? formatCurrency(projeto.orcamento)
          : null,
        prazoFormatado: projeto.prazo ? formatDate(projeto.prazo) : null,
      },
      cliente,
      clienteReutilizado,
    }
  })
}
