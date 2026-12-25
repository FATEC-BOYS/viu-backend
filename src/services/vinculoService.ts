import prisma from '../database/client.js'

/**
 * Vínculo designer ↔ cliente.
 *
 * O laço nasce do primeiro projeto em comum ou de um contato salvo antes dele.
 * Este serviço lida apenas com a exceção: o designer romper o laço, tirando o cliente da própria
 * carteira. Nada do que já foi trocado é apagado, e a conta do cliente não é
 * alterada de forma alguma.
 */
export class VinculoService {
  /** Vínculos rompidos do designer — a UI usa para filtrar a carteira. */
  async listRompidos(designerId: string) {
    return prisma.vinculoCliente.findMany({
      where: { designerId, rompidoEm: { not: null } },
      include: {
        cliente: { select: { id: true, nome: true, email: true, avatar: true } },
      },
      orderBy: { rompidoEm: 'desc' },
    })
  }

  /**
   * Confirma que o cliente está na carteira deste designer: por um projeto em
   * comum ou por ter sido salvo como contato antes do primeiro projeto. É a
   * mesma regra de `ClienteService`, que monta a lista. Sem nenhum dos dois,
   * aceitar qualquer id permitiria sondar o banco de usuários por tentativa.
   */
  private async estaNaCarteira(designerId: string, clienteId: string) {
    const [projeto, contato] = await Promise.all([
      prisma.projeto.findFirst({ where: { designerId, clienteId }, select: { id: true } }),
      prisma.vinculoCliente.findUnique({
        where: { designerId_clienteId: { designerId, clienteId } },
        select: { id: true },
      }),
    ])
    return !!projeto || !!contato
  }

  async romper(designerId: string, clienteId: string) {
    if (designerId === clienteId) throw new Error('Não é possível romper vínculo consigo mesmo')
    if (!(await this.estaNaCarteira(designerId, clienteId))) {
      throw new Error('Vínculo não encontrado')
    }

    return prisma.vinculoCliente.upsert({
      where: { designerId_clienteId: { designerId, clienteId } },
      create: { designerId, clienteId, rompidoEm: new Date() },
      update: { rompidoEm: new Date() },
      include: { cliente: { select: { id: true, nome: true, email: true } } },
    })
  }

  async restaurar(designerId: string, clienteId: string) {
    const vinculo = await prisma.vinculoCliente.findUnique({
      where: { designerId_clienteId: { designerId, clienteId } },
    })
    if (!vinculo || !vinculo.rompidoEm) throw new Error('Vínculo não está rompido')

    return prisma.vinculoCliente.update({
      where: { designerId_clienteId: { designerId, clienteId } },
      data: { rompidoEm: null },
      include: { cliente: { select: { id: true, nome: true, email: true } } },
    })
  }
}

export const vinculoService = new VinculoService()
