import { createHash } from 'crypto'

/**
 * Hash de token de sessão para guardar no banco.
 *
 * O banco guardava o token de acesso (JWT) e o refresh token crus: quem
 * lesse a tabela `sessoes` — backup vazado, SQL injection em outra rota,
 * acesso de leitura indevido — levava credenciais vivas de todo mundo, sem
 * precisar da senha de ninguém.
 *
 * SHA-256 sem salt basta aqui, e não é descuido: os tokens têm entropia alta
 * (JWT assinado com jti aleatório; refresh de 32 bytes sorteados), então não
 * há dicionário para atacar como há com senha. É o mesmo desenho que o
 * convite e a verificação de e-mail já usavam. Quem apresenta o token cru
 * continua entrando; o servidor hasheia e compara com o que está guardado.
 */
export function hashTokenDeSessao(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
