/**
 * E-mail é identificador, e identificador não tem caixa.
 *
 * O cadastro guardava o e-mail como digitado e o login buscava por igualdade
 * exata: quem se cadastrou como `Maria@Exemplo.com` (autocorreção do celular
 * faz isso sozinha) e depois digitou `maria@exemplo.com` levava "Email ou
 * senha inválidos" com a senha certa — e o "esqueci minha senha" também não
 * achava a conta. Pior: dava para criar uma segunda conta só mudando a caixa.
 *
 * A forma canônica é trim + minúsculas, aplicada na escrita e na leitura.
 * Contas antigas gravadas com maiúsculas continuam encontráveis porque as
 * buscas de login/recuperação caem para `mode: 'insensitive'` quando a forma
 * canônica não acha nada (ver usuarioService).
 */
export function normalizarEmail(email: string): string {
  return email.trim().toLowerCase()
}
