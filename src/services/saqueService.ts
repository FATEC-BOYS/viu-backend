import prisma from '../database/client.js'
import { formatCurrency, formatDate } from '../utils/formatters.js'
import {
  assertValidTransition,
  estadosNaoTerminais,
  DISPUTA_TRANSITIONS,
  SAQUE_TRANSITIONS,
} from '../utils/stateMachine.js'

const VALOR_MINIMO_SAQUE = 500 // R$ 5,00 em centavos

/**
 * Disputa em aberto congela o valor da fatura em `saldoBloqueado`. Enquanto ela
 * não termina, esse dinheiro não é sacável.
 *
 * A lista sai da própria máquina de estados em vez de ser escrita à mão: um
 * estado novo que ninguém lembrasse de incluir aqui viraria dinheiro liberado
 * durante uma disputa em andamento.
 */
const DISPUTA_STATUS_BLOQUEANTES = estadosNaoTerminais(DISPUTA_TRANSITIONS)

/**
 * Disputa não tem designerId — o vínculo é a fatura de onde o valor saiu.
 *
 * Disputa sem faturaId fica com saldoBloqueado 0 e não afeta nada, que é o
 * comportamento atual: disputa sem cobrança associada não trava saldo.
 */
function disputasBloqueantesWhere(designerId: string) {
  return {
    status: { in: DISPUTA_STATUS_BLOQUEANTES },
    fatura: { designerId, recebimentoDireto: false },
  }
}

/**
 * Um saque como a interface precisa dele.
 *
 * A formatação estava copiada em `listarSaques` e `listarSaquesAdmin` — e
 * faltava em `solicitarSaque`, que devolvia a linha crua do Prisma. A tela
 * insere o saque recém-criado direto na lista, então ele aparecia no histórico
 * SEM VALOR: só a chave e a data. Conferido no app antes do conserto.
 *
 * É o mesmo defeito que `faturaService` já tinha e resolveu do mesmo jeito:
 * uma função só, usada por todas as rotas que descrevem a entidade, para não
 * voltarem a divergir.
 */
function comValoresFormatados<T extends { valor: number; criadoEm: Date }>(saque: T) {
  return {
    ...saque,
    valorFormatado: formatCurrency(saque.valor),
    criadoEmFormatado: formatDate(saque.criadoEm),
  }
}

export class SaqueService {
  async listarChavesPix(usuarioId: string) {
    return prisma.chavePix.findMany({
      where: { usuarioId, ativa: true },
      orderBy: { criadoEm: 'desc' },
    })
  }

  async cadastrarChavePix(usuarioId: string, data: { tipo: string; chave: string; titular: string }) {
    const tiposValidos = ['CPF', 'EMAIL', 'TELEFONE', 'ALEATORIA']
    if (!tiposValidos.includes(data.tipo)) {
      throw new Error('Tipo de chave inválido. Escolha CPF, e-mail, telefone ou chave aleatória.')
    }
    return prisma.chavePix.create({ data: { ...data, usuarioId } })
  }

  async removerChavePix(id: string, usuarioId: string) {
    const chave = await prisma.chavePix.findUnique({ where: { id } })
    if (!chave || !chave.ativa) throw new Error('Chave PIX não encontrada')
    if (chave.usuarioId !== usuarioId) throw new Error('Acesso negado')

    await prisma.chavePix.update({ where: { id }, data: { ativa: false } })
  }

  async getSaldoDisponivel(designerId: string) {
    const [faturasPagas, saquesAtivos, disputasAbertas] = await Promise.all([
      prisma.fatura.aggregate({
        _sum: { valorLiquidoDesigner: true },
        where: { designerId, status: 'PAGA', recebimentoDireto: false },
      }),
      prisma.saque.aggregate({
        _sum: { valor: true },
        where: { designerId, status: { in: ['SOLICITADO', 'PROCESSANDO', 'CONCLUIDO'] } },
      }),
      prisma.disputa.aggregate({
        _sum: { saldoBloqueado: true },
        where: disputasBloqueantesWhere(designerId),
      }),
    ])

    const totalRecebido = faturasPagas._sum.valorLiquidoDesigner ?? 0
    const totalSacado = saquesAtivos._sum.valor ?? 0
    const saldoBloqueado = disputasAbertas._sum.saldoBloqueado ?? 0

    // Sem clamp em zero: estorno depois de saque concluido deixa saldo
    // negativo, e esconder isso atras de um Math.max transformaria uma divida
    // real em numero bonito. Quem consome precisa enxergar o buraco.
    const saldo = totalRecebido - totalSacado - saldoBloqueado

    return {
      saldo,
      saldoFormatado: formatCurrency(saldo),
      totalRecebido,
      totalRecebidoFormatado: formatCurrency(totalRecebido),
      totalSacado,
      totalSacadoFormatado: formatCurrency(totalSacado),
      // Exposto para a interface poder dizer por que o saldo caiu — numero que
      // encolhe sem explicacao parece dinheiro sumido.
      saldoBloqueado,
      saldoBloqueadoFormatado: formatCurrency(saldoBloqueado),
      /*
       * O mínimo vai junto do saldo porque é a mesma pergunta: "posso sacar?".
       *
       * A tela tinha a própria cópia do número (`valor < 500`) e a própria
       * frase ("Mínimo R$ 5,00"). Duas fontes para uma regra só: mudar aqui
       * deixaria a tela recusando um valor que o servidor aceita, ou pior,
       * prometendo um que ele recusa.
       */
      valorMinimo: VALOR_MINIMO_SAQUE,
      valorMinimoFormatado: formatCurrency(VALOR_MINIMO_SAQUE),
    }
  }

  async solicitarSaque(designerId: string, chavePixId: string, valor: number, chaveIdempotencia?: string) {
    if (valor < VALOR_MINIMO_SAQUE) {
      throw new Error(`O valor mínimo de saque é ${formatCurrency(VALOR_MINIMO_SAQUE)}. Junte um pouco mais de saldo ou saque um valor maior.`)
    }

    /*
     * Duplo clique/retry com a mesma chave devolve o saque que já existe —
     * sem isto, dois cliques criavam dois saques e dividiam o saldo, e a
     * pessoa só percebia no extrato.
     */
    if (chaveIdempotencia) {
      const existente = await prisma.saque.findUnique({
        where: { chaveIdempotencia },
        include: { chavePix: true },
      })
      if (existente) {
        if (existente.designerId !== designerId) throw new Error('Acesso negado')
        return comValoresFormatados(existente)
      }
    }

    // SERIALIZABLE isolation: PostgreSQL serializes concurrent saque requests for the same
    // designer — one will succeed, the other will get a serialization error and be retried.
    // READ COMMITTED alone is insufficient because two concurrent reads see the same balance
    // snapshot before either write commits, allowing both to pass the balance check.
    return prisma.$transaction(
      async (tx) => {
        const chave = await tx.chavePix.findUnique({ where: { id: chavePixId } })
        if (!chave || !chave.ativa) throw new Error('Chave PIX não encontrada ou inativa')
        if (chave.usuarioId !== designerId) throw new Error('Acesso negado')

        // As tres leituras rodam com `tx`, nao com o prisma global: fora da
        // transacao seria TOCTOU — uma disputa aberta entre a leitura e o
        // insert passaria batido e o valor em disputa sairia mesmo assim.
        const [faturasPagas, saquesAtivos, disputasAbertas] = await Promise.all([
          tx.fatura.aggregate({
            _sum: { valorLiquidoDesigner: true },
            where: { designerId, status: 'PAGA', recebimentoDireto: false },
          }),
          tx.saque.aggregate({
            _sum: { valor: true },
            where: { designerId, status: { in: ['SOLICITADO', 'PROCESSANDO', 'CONCLUIDO'] } },
          }),
          tx.disputa.aggregate({
            _sum: { saldoBloqueado: true },
            where: disputasBloqueantesWhere(designerId),
          }),
        ])
        const saldo =
          (faturasPagas._sum.valorLiquidoDesigner ?? 0) -
          (saquesAtivos._sum.valor ?? 0) -
          (disputasAbertas._sum.saldoBloqueado ?? 0)
        if (valor > saldo) throw new Error('Saldo insuficiente para este saque. Confira o saldo disponível e tente um valor menor.')

        const criado = await tx.saque.create({
          data: {
            designerId,
            chavePixId,
            valor,
            status: 'SOLICITADO',
            ...(chaveIdempotencia ? { chaveIdempotencia } : {}),
          },
          include: { chavePix: true },
        })
        // Pelo mesmo formatador das listagens: a tela insere este objeto
        // direto no histórico, e sem isto a linha nascia sem valor.
        return comValoresFormatados(criado)
      },
      { isolationLevel: 'Serializable' },
    )
  }

  // Admin: avança status do saque através da state machine.
  // Quando → CONCLUIDO, grava LedgerEntry de DEBITO atomicamente.
  async processarSaque(id: string, novoStatus: string) {
    const saque = await prisma.saque.findUnique({ where: { id } })
    if (!saque) throw new Error('Saque não encontrado')

    /*
     * Repetir o mesmo status é sucesso, não erro: duplo clique do admin em
     * "concluir" respondia 409 na segunda vez e, pior, a corrida entre os
     * dois cliques podia lançar o DEBITO duas vezes no ledger.
     */
    if (saque.status === novoStatus) return saque

    assertValidTransition('Saque', SAQUE_TRANSITIONS, saque.status, novoStatus)

    /*
     * CAS no status lido + ledger por upsert na referência única: exatamente
     * um processamento conclui e lança; o outro recebe o saque já no estado
     * pedido.
     */
    return prisma.$transaction(async (tx) => {
      const { count } = await tx.saque.updateMany({
        where: { id, status: saque.status },
        data: { status: novoStatus },
      })
      if (count === 0) {
        const atual = await tx.saque.findUnique({ where: { id } })
        if (atual && atual.status === novoStatus) return atual
        throw new Error('Saque foi alterado por outra operação. Recarregue e tente de novo.')
      }
      if (novoStatus === 'CONCLUIDO') {
        await tx.ledgerEntry.upsert({
          where: { referencia: `saque:${id}` },
          update: {},
          create: {
            tipo: 'DEBITO',
            valor: saque.valor,
            descricao: 'Saque concluído',
            referencia: `saque:${id}`,
            designerId: saque.designerId,
          },
        })
      }
      return tx.saque.findUnique({ where: { id } })
    })
  }

  async listarSaques(designerId: string) {
    const saques = await prisma.saque.findMany({
      where: { designerId },
      include: { chavePix: true },
      orderBy: { criadoEm: 'desc' },
    })
    return saques.map(comValoresFormatados)
  }

  async listarSaquesAdmin(filtros: { status?: string; designerId?: string }) {
    const saques = await prisma.saque.findMany({
      where: {
        ...(filtros.status ? { status: filtros.status } : {}),
        ...(filtros.designerId ? { designerId: filtros.designerId } : {}),
      },
      include: {
        chavePix: true,
        designer: { select: { id: true, nome: true, email: true } },
      },
      orderBy: { criadoEm: 'desc' },
    })
    return saques.map(comValoresFormatados)
  }

  async listarLedger(designerId: string) {
    const entries = await prisma.ledgerEntry.findMany({
      where: { designerId },
      orderBy: { criadoEm: 'desc' },
    })
    return entries.map((e) => ({
      ...e,
      valorFormatado: formatCurrency(e.valor),
      criadoEmFormatado: formatDate(e.criadoEm),
    }))
  }
}

const _svc = new SaqueService()
export const listarChavesPix = (...args: Parameters<SaqueService['listarChavesPix']>) => _svc.listarChavesPix(...args)
export const cadastrarChavePix = (...args: Parameters<SaqueService['cadastrarChavePix']>) => _svc.cadastrarChavePix(...args)
export const removerChavePix = (...args: Parameters<SaqueService['removerChavePix']>) => _svc.removerChavePix(...args)
export const getSaldoDisponivel = (...args: Parameters<SaqueService['getSaldoDisponivel']>) => _svc.getSaldoDisponivel(...args)
export const solicitarSaque = (...args: Parameters<SaqueService['solicitarSaque']>) => _svc.solicitarSaque(...args)
export const processarSaque = (...args: Parameters<SaqueService['processarSaque']>) => _svc.processarSaque(...args)
export const listarSaques = (...args: Parameters<SaqueService['listarSaques']>) => _svc.listarSaques(...args)
export const listarSaquesAdmin = (...args: Parameters<SaqueService['listarSaquesAdmin']>) => _svc.listarSaquesAdmin(...args)
export const listarLedger = (...args: Parameters<SaqueService['listarLedger']>) => _svc.listarLedger(...args)
