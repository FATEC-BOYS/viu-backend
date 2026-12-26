-- O tour de boas-vindas aparece sozinho uma vez por conta. Mora na conta, e não
-- no navegador, para não voltar a cada aparelho novo.
ALTER TABLE "usuarios" ADD COLUMN IF NOT EXISTS "tourDispensadoEm" TIMESTAMP(3);

-- Quem já usava o VIU não é interrompido por boas-vindas; pode ver pela Ajuda.
-- A data fixa mantém a migração reexecutável sem dispensar contas novas.
UPDATE "usuarios" SET "tourDispensadoEm" = CURRENT_TIMESTAMP
WHERE "tourDispensadoEm" IS NULL AND "criadoEm" < TIMESTAMP '2026-12-26 03:00:00';
