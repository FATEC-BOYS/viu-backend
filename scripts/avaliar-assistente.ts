/**
 * Roda as perguntas de tests/assistente/casos.ts contra o modelo de verdade.
 *
 *   npm run assistente:avaliar
 *
 * Usa a OPENAI_API_KEY e o OPENAI_ASSISTENTE_MODEL do ambiente e gasta crédito:
 * uma chamada por pergunta. Fica fora do CI por isso. Sai com código 1 se algum
 * caso falhar, para não ligar o chat por cima de uma regressão.
 */
import 'dotenv/config'
import { env } from '../src/config/env.js'
import { perguntarAoModelo } from '../src/services/assistenteService.js'
import { CASOS, conferirCaso } from '../tests/assistente/casos.js'

if (!env.OPENAI_API_KEY || !env.OPENAI_ASSISTENTE_MODEL) {
  console.error('Preencha OPENAI_API_KEY e OPENAI_ASSISTENTE_MODEL para avaliar.')
  process.exit(1)
}

let falharam = 0
for (const caso of CASOS) {
  let falhas: string[]
  let resposta = ''
  try {
    const saida = await perguntarAoModelo([...(caso.antes ?? []), { de: 'pessoa', texto: caso.pergunta }], caso.publico)
    resposta = saida.resposta
    falhas = conferirCaso(caso, saida)
  } catch (erro) {
    falhas = [`o modelo não respondeu: ${erro instanceof Error ? erro.message : String(erro)}`]
  }
  if (falhas.length) falharam++
  console.log(`${falhas.length ? '✗' : '✓'} ${caso.nome}\n  > ${caso.pergunta}\n  < ${resposta}`)
  for (const falha of falhas) console.log(`  ! ${falha}`)
}

console.log(`\n${env.OPENAI_ASSISTENTE_MODEL}: ${CASOS.length - falharam} de ${CASOS.length} passaram.`)
process.exit(falharam ? 1 : 0)
