/**
 * Escape para interpolar texto de usuário em HTML de e-mail.
 *
 * O nome vem do cadastro, que quem cadastra controla: um nome como
 * `<a href="https://golpe">clique</a>` entrava cru no corpo do e-mail de
 * redefinição de senha e de aviso de conta criada por terceiro — o e-mail
 * legítimo do VIU virando vetor de phishing com a nossa assinatura.
 */
export function escapeHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Assunto de e-mail não aceita quebra de linha — nome com \n vira espaço. */
export function semQuebraDeLinha(texto: string): string {
  return texto.replace(/[\r\n]+/g, ' ').trim()
}
