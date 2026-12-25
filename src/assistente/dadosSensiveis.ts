/**
 * Tira da mensagem o que não pode sair do VIU, antes de ela ir para o provedor
 * de IA. A tela já pede para não enviar; isto é para quando enviam mesmo assim.
 */
function pareceCartao(numero: string): boolean {
  const digitos = [...numero].filter((c) => c >= '0' && c <= '9').map(Number).reverse()
  if (digitos.length < 13 || digitos.length > 19) return false
  const soma = digitos.reduce((total, d, i) => {
    const valor = i % 2 ? d * 2 : d
    return total + (valor > 9 ? valor - 9 : valor)
  }, 0)
  return soma % 10 === 0
}

export function ocultarDadosSensiveis(texto: string): string {
  return texto
    .replace(/\d(?:[ .-]?\d){12,18}/g, (n) => (pareceCartao(n) ? '[cartão removido]' : n))
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF removido]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[e-mail removido]')
    .replace(/(\bsenha\b[^\S\n]*(?:é|eh|:|=)[^\S\n]*)\S+/giu, '$1[senha removida]')
    // "senha e agora?" é pergunta; só com número no meio "e" vira "é" sem acento.
    .replace(/(\bsenha e )(?=\S*\d)\S+/giu, '$1[senha removida]')
    .replace(/(\bc[óo]digo\b\D{0,40})\d{6}\b/giu, '$1[código removido]')
}
