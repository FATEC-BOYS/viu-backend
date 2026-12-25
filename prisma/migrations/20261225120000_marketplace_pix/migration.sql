-- Faturas existentes mantêm o canal anterior.
ALTER TABLE "faturas" ADD COLUMN IF NOT EXISTS "recebimentoDireto" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "mercado_pago_vinculos" ADD COLUMN IF NOT EXISTS "requerReconexao" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "marketplace_pix" (
  "id" TEXT NOT NULL,
  "faturaId" TEXT NOT NULL,
  "vendedorMpId" TEXT NOT NULL,
  "valor" INTEGER NOT NULL CHECK ("valor" > 0),
  "taxaPlataforma" INTEGER NOT NULL CHECK ("taxaPlataforma" >= 0 AND "taxaPlataforma" < "valor"),
  "chaveEstorno" TEXT NOT NULL,
  "mpPaymentId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'CRIANDO',
  "qrCode" TEXT,
  "qrCodeText" TEXT,
  "expiraEm" TIMESTAMP(3) NOT NULL,
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoEm" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "marketplace_pix_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "marketplace_pix_faturaId_fkey" FOREIGN KEY ("faturaId") REFERENCES "faturas"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "marketplace_pix_status_check" CHECK ("status" IN ('CRIANDO','INCERTO','PENDENTE','PROCESSANDO','APROVADO','REJEITADO','CANCELADO','ESTORNADO','REVISAR'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "marketplace_pix_faturaId_key" ON "marketplace_pix"("faturaId");
CREATE UNIQUE INDEX IF NOT EXISTS "marketplace_pix_chaveEstorno_key" ON "marketplace_pix"("chaveEstorno");
CREATE UNIQUE INDEX IF NOT EXISTS "marketplace_pix_mpPaymentId_key" ON "marketplace_pix"("mpPaymentId");
CREATE INDEX IF NOT EXISTS "marketplace_pix_status_idx" ON "marketplace_pix"("status");
