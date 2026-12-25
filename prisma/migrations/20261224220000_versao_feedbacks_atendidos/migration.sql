-- Feedbacks que cada versão da arte atendeu, marcados no upload da entrega.
--
-- Ids soltos em TEXT[], sem chave estrangeira: é um carimbo de "esta entrega
-- responde a estes comentários", não uma relação que precise de integridade.
-- Feedback apagado depois simplesmente não resolve na leitura. Quem garante
-- que cada id pertence à arte é o serviço, na escrita, descartando id alheio
-- ou inválido em silêncio — nunca bloqueando o upload por causa disso.
--
-- Versão antiga nasce com '{}' de propósito: ninguém marcou o que ela
-- atendeu, e inferir por timestamp produziria um palpite indistinguível de
-- um registro.
--
-- IF NOT EXISTS porque migração nova aqui precisa aguentar rodar duas vezes
-- (ver tests/migracoesIdempotentes.test.ts).

-- AlterTable
ALTER TABLE "arte_versoes" ADD COLUMN IF NOT EXISTS "feedbackIds" TEXT[] NOT NULL DEFAULT '{}';
