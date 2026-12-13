-- Auditoria de login/segurança (2026-12-13)
--
-- 1) Sessões: token e refresh deixam de ficar crus no banco. As colunas novas
--    guardam SHA-256 (hex) do valor que o navegador apresenta, populadas a
--    partir das antigas — sessão viva continua viva, ninguém é deslogado
--    pelo deploy. Colunas novas (e não UPDATE na mesma) porque o refresh cru
--    já é 64 hex, indistinguível do próprio hash: reexecutar um UPDATE
--    hashearia o hash e mataria todas as sessões. O bloco DO confere a
--    existência das colunas antigas para a migração aguentar rodar de novo.
-- 2) LedgerEntry.referencia única: o mesmo fato financeiro não lança duas
--    vezes. Duplicados pré-existentes NÃO são apagados (é dinheiro, é
--    prova): a linha mais antiga fica com a referência e as demais ganham
--    sufixo ':dup:<id>' para reconciliação manual.
-- 3) Saque.chave_idempotencia única (duplo clique/retry).
-- 4) Tokens de reset de senha no formato antigo (bcrypt, prefixo $2) são
--    invalidados: o novo formato é SHA-256 indexável, sem varredura bcrypt.
--    Link de reset em aberto morre; basta pedir outro (validade era 1h).

ALTER TABLE "sessoes" ADD COLUMN IF NOT EXISTS "token_hash" TEXT;
ALTER TABLE "sessoes" ADD COLUMN IF NOT EXISTS "refresh_token_hash" TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'sessoes' AND column_name = 'token'
  ) THEN
    UPDATE "sessoes"
       SET "token_hash" = encode(sha256(convert_to("token", 'UTF8')), 'hex')
     WHERE "token_hash" IS NULL;
    UPDATE "sessoes"
       SET "refresh_token_hash" = encode(sha256(convert_to("refreshToken", 'UTF8')), 'hex')
     WHERE "refresh_token_hash" IS NULL AND "refreshToken" IS NOT NULL;
  END IF;
END $$;

-- Sessão sem hash não autentica mais; se alguma linha ficou para trás
-- (token nulo não existe, a coluna era NOT NULL), ela é desativada em vez
-- de derrubar a migração no SET NOT NULL.
UPDATE "sessoes" SET "ativo" = false WHERE "token_hash" IS NULL;
DELETE FROM "sessoes" WHERE "token_hash" IS NULL;

ALTER TABLE "sessoes" ALTER COLUMN "token_hash" SET NOT NULL;
ALTER TABLE "sessoes" DROP COLUMN IF EXISTS "token";
ALTER TABLE "sessoes" DROP COLUMN IF EXISTS "refreshToken";

CREATE UNIQUE INDEX IF NOT EXISTS "sessoes_token_hash_key" ON "sessoes"("token_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "sessoes_refresh_token_hash_key" ON "sessoes"("refresh_token_hash");
CREATE INDEX IF NOT EXISTS "sessoes_token_hash_idx" ON "sessoes"("token_hash");
CREATE INDEX IF NOT EXISTS "sessoes_refresh_token_hash_idx" ON "sessoes"("refresh_token_hash");

-- Ledger: renomeia duplicados antes do índice único.
WITH duplicados AS (
  SELECT "id",
         ROW_NUMBER() OVER (PARTITION BY "referencia" ORDER BY "criadoEm" ASC, "id" ASC) AS posicao
    FROM "ledger_entries"
   WHERE "referencia" IS NOT NULL
)
UPDATE "ledger_entries" l
   SET "referencia" = l."referencia" || ':dup:' || l."id"
  FROM duplicados d
 WHERE d."id" = l."id" AND d.posicao > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "ledger_entries_referencia_key" ON "ledger_entries"("referencia");

ALTER TABLE "saques" ADD COLUMN IF NOT EXISTS "chave_idempotencia" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "saques_chave_idempotencia_key" ON "saques"("chave_idempotencia");

UPDATE "usuarios"
   SET "passwordResetToken" = NULL, "passwordResetExpiresAt" = NULL
 WHERE "passwordResetToken" LIKE '$2%';
