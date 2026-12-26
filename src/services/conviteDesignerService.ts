import { createHash, randomBytes } from 'crypto'
import prisma from '../database/client.js'
import { TipoNotificacao } from '../types/enums.js'

/**
 * O cliente chama o designer dele para o VIU.
 *
 * O link vale para UMA conta. Ele entrega o nome e o contato do cliente a quem
 * aceitar, então link que vazou num grupo não pode virar lista de contatos para
 * todo mundo que clicar. Quem trabalha com dois designers gera dois links.
 */
const VALIDADE_MS = 30 * 24 * 60 * 60 * 1000

const hashDo = (token: string) => createHash('sha256').update(token).digest('hex')

/** O link não existe, venceu, já foi usado, ou quem convidou saiu do VIU. */
export class ConviteDesignerInvalidoError extends Error {
  constructor() {
    super('Este convite não vale mais. Peça um novo a quem te chamou.')
    this.name = 'ConviteDesignerInvalidoError'
  }
}

const aberto = (token: string) => ({
  tokenHash: hashDo(token),
  usadoEm: null,
  expiraEm: { gt: new Date() },
  cliente: { ativo: true },
})

/** O token cru só existe nesta resposta; o banco guarda o hash. */
export async function criarConviteDesigner(clienteId: string) {
  const token = randomBytes(24).toString('base64url')
  const expiraEm = new Date(Date.now() + VALIDADE_MS)
  await prisma.conviteDesigner.create({ data: { clienteId, tokenHash: hashDo(token), expiraEm } })
  return { token, expiraEm }
}

/** Antes do aceite, só o primeiro nome: a página é pública. */
export async function lerConviteDesigner(token: string) {
  const convite = await prisma.conviteDesigner.findFirst({
    where: aberto(token),
    select: { cliente: { select: { nome: true } } },
  })
  if (!convite) throw new ConviteDesignerInvalidoError()
  return { cliente: convite.cliente.nome.trim().split(/\s+/)[0] ?? '' }
}

export async function aceitarConviteDesigner(token: string, designer: { id: string; nome: string }) {
  return prisma.$transaction(async (tx) => {
    const convite = await tx.conviteDesigner.findFirst({
      where: aberto(token),
      select: { id: true, clienteId: true, cliente: { select: { nome: true } } },
    })
    if (!convite) throw new ConviteDesignerInvalidoError()

    // A condição repete `usadoEm: null`: dois aceites ao mesmo tempo passam pela
    // leitura acima, e só um pode levar o contato.
    const { count } = await tx.conviteDesigner.updateMany({
      where: { id: convite.id, usadoEm: null },
      data: { usadoEm: new Date(), usadoPorId: designer.id },
    })
    if (count !== 1) throw new ConviteDesignerInvalidoError()

    const { clienteId } = convite
    await tx.vinculoCliente.upsert({
      where: { designerId_clienteId: { designerId: designer.id, clienteId } },
      create: { designerId: designer.id, clienteId },
      // Os dois pediram: o cliente chamou e o designer aceitou. Restaura.
      update: { rompidoEm: null },
    })
    await tx.notificacao.create({
      data: {
        usuarioId: clienteId,
        tipo: TipoNotificacao.CONVITE_DESIGNER_ACEITO,
        titulo: 'Seu convite foi aceito',
        conteudo: `${designer.nome} aceitou seu convite e já pode te mandar artes pelo VIU.`,
        canal: 'SISTEMA',
      },
    })
    return { cliente: convite.cliente.nome }
  })
}
