-- Chamados de suporte: a pessoa pede ajuda, o admin responde dentro do VIU.
--
-- A conversa mora em tabela própria, e não em colunas de "resposta": quem
-- atende costuma precisar perguntar de volta.
--
-- IF NOT EXISTS porque migração nova aqui precisa aguentar rodar duas vezes
-- (ver tests/migracoesIdempotentes.test.ts).

-- CreateTable
CREATE TABLE IF NOT EXISTS "chamados" (
    "id" TEXT NOT NULL DEFAULT ('c'::text || encode(gen_random_bytes(12), 'hex'::text)),
    "assunto" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ABERTO',
    "tela" TEXT,
    "usuarioId" TEXT NOT NULL,
    "resolvidoEm" TIMESTAMP(3),
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chamados_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "chamado_mensagens" (
    "id" TEXT NOT NULL DEFAULT ('c'::text || encode(gen_random_bytes(12), 'hex'::text)),
    "texto" TEXT NOT NULL,
    "doSuporte" BOOLEAN NOT NULL DEFAULT false,
    "chamadoId" TEXT NOT NULL,
    "autorId" TEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chamado_mensagens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "chamados_usuarioId_atualizadoEm_idx" ON "chamados"("usuarioId", "atualizadoEm");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "chamados_status_atualizadoEm_idx" ON "chamados"("status", "atualizadoEm");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "chamado_mensagens_chamadoId_criadoEm_idx" ON "chamado_mensagens"("chamadoId", "criadoEm");

-- AddForeignKey
ALTER TABLE "chamados" DROP CONSTRAINT IF EXISTS "chamados_usuarioId_fkey";
ALTER TABLE "chamados" ADD CONSTRAINT "chamados_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "usuarios"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chamado_mensagens" DROP CONSTRAINT IF EXISTS "chamado_mensagens_chamadoId_fkey";
ALTER TABLE "chamado_mensagens" ADD CONSTRAINT "chamado_mensagens_chamadoId_fkey" FOREIGN KEY ("chamadoId") REFERENCES "chamados"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chamado_mensagens" DROP CONSTRAINT IF EXISTS "chamado_mensagens_autorId_fkey";
ALTER TABLE "chamado_mensagens" ADD CONSTRAINT "chamado_mensagens_autorId_fkey" FOREIGN KEY ("autorId") REFERENCES "usuarios"("id") ON DELETE CASCADE ON UPDATE CASCADE;
