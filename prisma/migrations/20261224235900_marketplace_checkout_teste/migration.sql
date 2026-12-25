CREATE TABLE IF NOT EXISTS "marketplace_checkouts_teste" (
    "projetoId" TEXT NOT NULL,
    "designerId" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "vendedorMpId" TEXT NOT NULL,
    "compradorMpId" TEXT NOT NULL,
    "valor" INTEGER NOT NULL CHECK ("valor" > 0),
    "status" TEXT NOT NULL DEFAULT 'CRIANDO',
    "preferenceId" TEXT,
    "checkoutUrl" TEXT,
    "pagamentoMpId" TEXT,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "marketplace_checkouts_teste_pkey" PRIMARY KEY ("projetoId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "marketplace_checkouts_teste_preferenceId_key" ON "marketplace_checkouts_teste"("preferenceId");
CREATE UNIQUE INDEX IF NOT EXISTS "marketplace_checkouts_teste_pagamentoMpId_key" ON "marketplace_checkouts_teste"("pagamentoMpId");
