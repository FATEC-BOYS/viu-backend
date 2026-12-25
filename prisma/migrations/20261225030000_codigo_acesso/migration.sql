-- Entrada do cliente por código, a partir do link da arte.
--
-- Quem apresenta o cliente ao VIU é o designer: a conta já existe quando o
-- link chega. O código prova que quem abriu o link é o dono daquele e-mail,
-- sem pedir uma senha que a pessoa nunca criou.
--
-- Preso ao link E ao usuário: código pedido por uma arte não abre outra, e
-- apagar qualquer um dos dois apaga o código junto.
--
-- IF NOT EXISTS porque migração nova aqui precisa aguentar rodar duas vezes
-- (ver tests/migracoesIdempotentes.test.ts).

-- CreateTable
CREATE TABLE IF NOT EXISTS "codigos_acesso" (
    "id" TEXT NOT NULL DEFAULT ('c'::text || encode(gen_random_bytes(12), 'hex'::text)),
    "codigoHash" TEXT NOT NULL,
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "encerradoEm" TIMESTAMP(3),
    "usuarioId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "codigos_acesso_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "codigos_acesso_usuarioId_criadoEm_idx" ON "codigos_acesso"("usuarioId", "criadoEm");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "codigos_acesso_linkId_idx" ON "codigos_acesso"("linkId");

-- AddForeignKey
ALTER TABLE "codigos_acesso" DROP CONSTRAINT IF EXISTS "codigos_acesso_usuarioId_fkey";
ALTER TABLE "codigos_acesso" ADD CONSTRAINT "codigos_acesso_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "usuarios"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "codigos_acesso" DROP CONSTRAINT IF EXISTS "codigos_acesso_linkId_fkey";
ALTER TABLE "codigos_acesso" ADD CONSTRAINT "codigos_acesso_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "link_compartilhado"("id") ON DELETE CASCADE ON UPDATE CASCADE;
