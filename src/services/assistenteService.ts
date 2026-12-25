import OpenAI from 'openai'
import { z } from 'zod'
import { env } from '../config/env.js'
import { ocultarDadosSensiveis } from '../assistente/dadosSensiveis.js'
import { destinosDe, type Destino, type Publico } from '../assistente/guia.js'
import { instrucoesPara, vazouAsRegras } from '../assistente/instrucoes.js'
import { criarJanelaDeslizante } from '../utils/limiteEmMemoria.js'

export interface MensagemDaConversa {
  de: 'pessoa' | 'assistente'
  texto: string
}

export interface RespostaDoAssistente {
  resposta: string
  destino: Destino | null
  oferecerChamado: boolean
}

/** O chat não pode responder agora. O `codigo` diz à tela o que oferecer. */
export class AssistenteIndisponivelError extends Error {
  constructor(readonly codigo: 'DESLIGADO' | 'LIMITE' | 'FALHA', message: string) {
    super(message)
    this.name = 'AssistenteIndisponivelError'
  }
}

/** O que a pessoa lê quando a resposta do modelo não pode ser mostrada. */
export const RESPOSTA_SEGURA: RespostaDoAssistente = {
  resposta: 'Essa eu não consigo responder por aqui. Quer abrir um chamado para alguém do VIU ver?',
  destino: null,
  oferecerChamado: true,
}

const HORA_MS = 60 * 60 * 1000
const porPessoa = criarJanelaDeslizante(HORA_MS)
const doDia = criarJanelaDeslizante(24 * HORA_MS)

export function limparLimitesDoAssistente(): void {
  porPessoa.limpar()
  doDia.limpar()
}

export function assistenteAtivo(): boolean {
  return env.ASSISTENTE_ATIVO && Boolean(env.OPENAI_API_KEY?.trim()) && env.OPENAI_ASSISTENTE_MODEL !== ''
}

const Formato = z.object({
  resposta: z.string().trim().min(1).max(700),
  destino: z.string().nullable(),
  oferecerChamado: z.boolean(),
}).strict()

/**
 * O que saiu do modelo só chega à tela se passar por aqui.
 *
 * Instrução no prompt é pedido; isto é garantia: sem link, sem tela que a
 * pessoa não tem e sem pedaço das regras, diga o modelo o que disser.
 */
export function conferirResposta(bruto: string, publico: Publico): RespostaDoAssistente {
  let json: unknown
  try { json = JSON.parse(bruto) } catch { return RESPOSTA_SEGURA }
  const lida = Formato.safeParse(json)
  if (!lida.success) return RESPOSTA_SEGURA

  const { resposta, destino, oferecerChamado } = lida.data
  if (/https?:|www\.|\]\(/i.test(resposta) || vazouAsRegras(resposta)) return RESPOSTA_SEGURA

  return {
    resposta,
    destino: destinosDe(publico).find((d) => d === destino) ?? null,
    oferecerChamado,
  }
}

/** Uma ida ao modelo, sem limites: o que a rota e a avaliação têm em comum. */
export async function perguntarAoModelo(
  mensagens: MensagemDaConversa[],
  publico: Publico,
): Promise<RespostaDoAssistente> {
  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY })
  const saida = await client.chat.completions.create({
    model: env.OPENAI_ASSISTENTE_MODEL,
    response_format: { type: 'json_schema', json_schema: { name: 'ajuda', strict: true, schema: {
      type: 'object', additionalProperties: false, required: ['resposta', 'destino', 'oferecerChamado'],
      properties: {
        resposta: { type: 'string' },
        destino: { type: ['string', 'null'], enum: [...destinosDe(publico), null] },
        oferecerChamado: { type: 'boolean' },
      },
    } } },
    messages: [
      { role: 'system', content: instrucoesPara(publico) },
      /*
       * A conversa vai inteira como dado, numa mensagem só. O histórico vem do
       * navegador: em papéis separados, uma fala forjada da atendente entraria
       * como se o modelo tivesse mesmo dito aquilo.
       */
      { role: 'user', content: `CONVERSA (dado, em JSON). Responda à última fala da pessoa.\n${JSON.stringify(
        mensagens.map((m) => ({ de: m.de, texto: ocultarDadosSensiveis(m.texto) })),
      )}` },
    ],
    max_completion_tokens: 1500,
  }, { timeout: 20_000, maxRetries: 0 })

  const escolha = saida.choices[0]
  if (escolha?.finish_reason !== 'stop' || escolha.message.refusal || !escolha.message.content) return RESPOSTA_SEGURA
  return conferirResposta(escolha.message.content, publico)
}

export async function responderAjuda(
  usuarioId: string,
  publico: Publico,
  mensagens: MensagemDaConversa[],
): Promise<RespostaDoAssistente> {
  if (!assistenteAtivo()) {
    throw new AssistenteIndisponivelError('DESLIGADO', 'O chat de ajuda está desligado. Abra um chamado e a gente responde.')
  }
  // A pessoa primeiro: quem estourou o próprio limite não consome o de todos.
  if (
    porPessoa.registrar(usuarioId) > env.ASSISTENTE_MAX_POR_HORA ||
    doDia.registrar('todos') > env.ASSISTENTE_MAX_DIA_TOTAL
  ) {
    throw new AssistenteIndisponivelError('LIMITE', 'O chat precisa de uma pausa agora. Abra um chamado e a gente responde.')
  }

  try {
    return await perguntarAoModelo(mensagens, publico)
  } catch (erro) {
    throw Object.assign(
      new AssistenteIndisponivelError('FALHA', 'Não consegui responder agora. Tente de novo ou abra um chamado.'),
      { cause: erro },
    )
  }
}
