/**
 * Máquina de estados para as entidades do domínio.
 *
 * Cada mapa define as transições PERMITIDAS: dado o status atual,
 * quais são os próximos estados válidos. Um array vazio significa
 * estado terminal — nenhuma transição é permitida a partir dele.
 *
 * Use assertValidTransition() nos services antes de qualquer update de status.
 */

import { RecusaDeRegra } from './recusaDeRegra.js'

type TransitionMap = Record<string, string[]>

// ─── Definições de transição ─────────────────────────────────────────────────

export const PROJETO_TRANSITIONS: TransitionMap = {
  // RASCUNHO: aguardando aceite do convite pela outra parte
  RASCUNHO:     ['EM_ANDAMENTO', 'CANCELADO'],
  EM_ANDAMENTO: ['PAUSADO', 'CONCLUIDO', 'CANCELADO'],
  PAUSADO:      ['EM_ANDAMENTO', 'CANCELADO'],
  CONCLUIDO:    [],
  CANCELADO:    [],
}

// APROVADO é terminal: arte aprovada não volta para análise.
// REJEITADO pode retornar para EM_ANALISE quando o designer resubmete.
export const ARTE_TRANSITIONS: TransitionMap = {
  EM_ANALISE: ['APROVADO', 'REJEITADO'],
  APROVADO:   [],
  REJEITADO:  ['EM_ANALISE'],
}

export const TAREFA_TRANSITIONS: TransitionMap = {
  PENDENTE:     ['EM_ANDAMENTO', 'CANCELADA'],
  EM_ANDAMENTO: ['CONCLUIDA', 'CANCELADA', 'PENDENTE'],
  CONCLUIDA:    ['EM_ANDAMENTO'],
  CANCELADA:    [],
}

export const APROVACAO_TRANSITIONS: TransitionMap = {
  PENDENTE:  ['APROVADO', 'REJEITADO'],
  APROVADO:  [],
  REJEITADO: [],
}

// Pagamentos controlados principalmente via webhook do gateway.
export const FATURA_TRANSITIONS: TransitionMap = {
  PENDENTE:  ['PAGA', 'CANCELADA'],
  PAGA:      ['ESTORNADA'],
  CANCELADA: [],
  ESTORNADA: [],
}

export const PAGAMENTO_TRANSITIONS: TransitionMap = {
  PENDENTE:    ['PROCESSANDO', 'APROVADO', 'REJEITADO', 'CANCELADO'],
  PROCESSANDO: ['APROVADO', 'REJEITADO', 'CANCELADO'],
  APROVADO:    ['ESTORNADO'],
  REJEITADO:   [],
  CANCELADO:   [],
  ESTORNADO:   [],
}

// Saques processados por admins — designer só solicita.
export const SAQUE_TRANSITIONS: TransitionMap = {
  SOLICITADO:  ['PROCESSANDO', 'CANCELADO'],
  PROCESSANDO: ['CONCLUIDO', 'CANCELADO'],
  CONCLUIDO:   [],
  CANCELADO:   [],
}

export const ASSINATURA_TRANSITIONS: TransitionMap = {
  PENDENTE:  ['ATIVA', 'CANCELADA'],
  ATIVA:     ['PAUSADA', 'CANCELADA'],
  PAUSADA:   ['ATIVA', 'CANCELADA'],
  CANCELADA: [],
}

export const DISPUTA_TRANSITIONS: TransitionMap = {
  ABERTA:            ['EM_ANALISE', 'RESOLVIDA_DESIGNER', 'RESOLVIDA_CLIENTE', 'ESCALADA'],
  EM_ANALISE:        ['RESOLVIDA_DESIGNER', 'RESOLVIDA_CLIENTE', 'ESCALADA'],
  ESCALADA:          ['RESOLVIDA_DESIGNER', 'RESOLVIDA_CLIENTE'],
  RESOLVIDA_DESIGNER: [],
  RESOLVIDA_CLIENTE:  [],
}

/**
 * Resolvido não é terminal: quem pediu ajuda pode dizer que não resolveu, e o
 * chamado volta para a fila com a conversa inteira.
 */
export const CHAMADO_TRANSITIONS: TransitionMap = {
  ABERTO:         ['EM_ATENDIMENTO', 'RESOLVIDO'],
  EM_ATENDIMENTO: ['ABERTO', 'RESOLVIDO'],
  RESOLVIDO:      ['ABERTO', 'EM_ATENDIMENTO'],
}

/**
 * Estados dos quais ainda se pode sair — os que têm ao menos uma transição.
 *
 * Serve para perguntar "isto já acabou?" sem repetir a lista de estados finais
 * à mão em outro arquivo. Uma lista copiada sai de sincronia no dia em que um
 * estado novo aparece, e o efeito de esquecer um estado aqui é liberar dinheiro
 * que devia estar travado.
 */
export function estadosNaoTerminais(transitions: TransitionMap): string[] {
  return Object.entries(transitions)
    .filter(([, permitidos]) => permitidos.length > 0)
    .map(([estado]) => estado)
}

/**
 * Como cada status se chama para quem lê a tela, por entidade.
 *
 * Fica junto dos mapas de transição pelo mesmo motivo do `ROTULO_NOTIFICACAO`:
 * estado novo sem rótulo aparece na interface escrito `RESOLVIDA_CLIENTE`.
 * Status fora do mapa cai na forma legível do próprio enum — feio, mas nunca
 * inglês nem caixa alta gritando.
 */
const ROTULOS_STATUS: Record<string, Record<string, string>> = {
  Projeto: {
    RASCUNHO: 'aguardando o aceite do cliente',
    EM_ANDAMENTO: 'em andamento',
    PAUSADO: 'pausado',
    CONCLUIDO: 'concluído',
    CANCELADO: 'cancelado',
  },
  Arte: {
    EM_ANALISE: 'em análise',
    APROVADO: 'aprovada',
    REJEITADO: 'recusada',
  },
  Tarefa: {
    PENDENTE: 'pendente',
    EM_ANDAMENTO: 'em andamento',
    CONCLUIDA: 'concluída',
    CANCELADA: 'cancelada',
  },
  Aprovação: {
    PENDENTE: 'pendente',
    APROVADO: 'aprovada',
    REJEITADO: 'recusada',
  },
  Fatura: {
    PENDENTE: 'pendente',
    PAGA: 'paga',
    CANCELADA: 'cancelada',
    ESTORNADA: 'estornada',
  },
  Pagamento: {
    PENDENTE: 'pendente',
    PROCESSANDO: 'em processamento',
    APROVADO: 'aprovado',
    REJEITADO: 'recusado',
    CANCELADO: 'cancelado',
    ESTORNADO: 'estornado',
  },
  Saque: {
    SOLICITADO: 'solicitado',
    PROCESSANDO: 'em processamento',
    CONCLUIDO: 'concluído',
    CANCELADO: 'cancelado',
  },
  Assinatura: {
    PENDENTE: 'pendente',
    ATIVA: 'ativa',
    PAUSADA: 'pausada',
    CANCELADA: 'cancelada',
    EXPIRADA: 'expirada',
  },
  Disputa: {
    ABERTA: 'aberta',
    EM_ANALISE: 'em análise',
    ESCALADA: 'em análise da equipe do VIU',
    RESOLVIDA_DESIGNER: 'resolvida a favor do designer',
    RESOLVIDA_CLIENTE: 'resolvida a favor do cliente',
  },
  Chamado: {
    ABERTO: 'aberto',
    EM_ATENDIMENTO: 'em atendimento',
    RESOLVIDO: 'resolvido',
  },
}

function rotuloStatus(entity: string, status: string): string {
  return ROTULOS_STATUS[entity]?.[status] ?? status.toLowerCase().replace(/_/g, ' ')
}

// ─── Validação ────────────────────────────────────────────────────────────────

export function assertValidTransition(
  entity: string,
  transitions: TransitionMap,
  from: string,
  to: string,
): void {
  const allowed = transitions[from]
  /*
   * `Error` puro de propósito: um status que a máquina não conhece não é o
   * cliente pedindo o impossível — é uma linha nossa em estado que o código
   * não prevê, ou um mapa incompleto. Isso É falha do servidor, e 500 com
   * mensagem genérica em produção é a resposta certa.
   */
  if (allowed === undefined) {
    throw new Error(`Status desconhecido para ${entity}: "${from}"`)
  }
  /*
   * Já isto é o cliente pedindo uma mudança que conflita com o estado atual:
   * 409, com a frase inteira. Ver `recusaDeRegra.ts`.
   */
  if (!allowed.includes(to)) {
    /*
     * A frase é copy da interface, não log: quem lê é a pessoa que arrastou o
     * cartão no Board. Enum cru ("CONCLUIDO"), "terminal" e "Transição
     * inválida" são vocabulário nosso; o que ela precisa saber é onde a coisa
     * está, que dali não sai (ou para onde pode ir). Os rótulos são por
     * entidade porque o mesmo status muda de gênero e de sentido — arte
     * APROVADO é "aprovada", pagamento APROVADO é "aprovado".
     */
    throw new RecusaDeRegra(
      allowed.length === 0
        ? `${entity} ${rotuloStatus(entity, from)} não pode mais mudar de status.`
        : `${entity} ${rotuloStatus(entity, from)} não pode ir para ` +
            `"${rotuloStatus(entity, to)}". Daqui, só pode: ` +
            `${allowed.map((status) => rotuloStatus(entity, status)).join(', ')}.`,
    )
  }
}

/**
 * Os estados a partir dos quais se pode chegar a `destino`.
 *
 * Serve para perguntar "esta linha ainda pode ser estornada?" sem repetir
 * `['PAGA']` à mão em cada arquivo que estorna. É a mesma razão de
 * `estadosNaoTerminais`: lista copiada sai de sincronia, e aqui o efeito de
 * errar é estornar duas vezes — ou não estornar.
 */
export function estadosQueLevamA(transitions: TransitionMap, destino: string): string[] {
  return Object.entries(transitions)
    .filter(([, permitidos]) => permitidos.includes(destino))
    .map(([estado]) => estado)
}
