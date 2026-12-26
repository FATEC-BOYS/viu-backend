import 'dotenv/config'
import { verificarPreparoMercadoPago, type AlvoMercadoPago } from '../src/utils/mercadoPagoPreflight.js'

const args = process.argv.slice(2)
const argumento = args[0] ?? '--alvo=pix'
if (args.length > 1 || !['--alvo=oauth', '--alvo=pix'].includes(argumento)) {
  console.error('Uso: npm run mercado-pago:preflight -- --alvo=oauth|pix')
  process.exit(2)
}
const alvo = argumento.slice('--alvo='.length) as AlvoMercadoPago
const resultado = verificarPreparoMercadoPago(process.env, alvo)
console.log('Verificação local de configuração para ' + alvo + '. Nenhuma alteração ou chamada externa.')
for (const nome of Object.keys(resultado.flags)) {
  const atual = process.env[nome]
  const estado = atual === undefined ? 'ausente' : atual === 'true' ? 'ligada' : atual === 'false' ? 'desligada' : 'inválida'
  console.log('Flag ' + nome + ' — atual: ' + estado)
}
if (resultado.problemas.length) {
  console.error('Revisar os campos abaixo (ausentes ou inválidos):')
  for (const nome of resultado.problemas) console.error('- ' + nome)
  process.exitCode = 1
} else {
  console.log('Configuração local compatível com o alvo.')
}
console.log('Ainda requer validação no Mercado Pago, revisão das migrações e autorização operacional.')
