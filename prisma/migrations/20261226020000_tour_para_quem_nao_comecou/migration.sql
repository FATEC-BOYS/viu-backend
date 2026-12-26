-- A migração do tour dispensou toda conta que já existia. Só que designer sem
-- nenhum projeto ainda está no primeiro passo: é quem mais precisa dele.
--
-- O corte na data pega só a dispensa feita por aquela migração. Quem vir ou
-- pular o tour depois fica com data mais nova, e reexecutar isto não o traz
-- de volta.
UPDATE "usuarios" u SET "tourDispensadoEm" = NULL
WHERE u."tipo" = 'DESIGNER'
  AND u."criadoEm" < TIMESTAMP '2026-12-26 00:00:00'
  AND u."tourDispensadoEm" < TIMESTAMP '2026-12-26 01:00:00'
  AND NOT EXISTS (SELECT 1 FROM "projetos" p WHERE p."designerId" = u."id");
