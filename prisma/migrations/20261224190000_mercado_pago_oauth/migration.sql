-- Vínculo do vendedor; não há alteração de faturas/saques nesta etapa.
CREATE TABLE "mercado_pago_vinculos" (
    "usuarioId" TEXT NOT NULL,
    "mpUserId" TEXT NOT NULL,
    "accessTokenCifrado" TEXT NOT NULL,
    "refreshTokenCifrado" TEXT NOT NULL,
    "escopo" TEXT NOT NULL,
    "modoTeste" BOOLEAN NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mercado_pago_vinculos_pkey" PRIMARY KEY ("usuarioId")
);
CREATE UNIQUE INDEX "mercado_pago_vinculos_mpUserId_key" ON "mercado_pago_vinculos"("mpUserId");
ALTER TABLE "mercado_pago_vinculos" ADD CONSTRAINT "mercado_pago_vinculos_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "usuarios"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "mercado_pago_oauth_estados" (
    "usuarioId" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "verificadorCifrado" TEXT NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mercado_pago_oauth_estados_pkey" PRIMARY KEY ("usuarioId")
);
CREATE UNIQUE INDEX "mercado_pago_oauth_estados_stateHash_key" ON "mercado_pago_oauth_estados"("stateHash");
CREATE INDEX "mercado_pago_oauth_estados_expiraEm_idx" ON "mercado_pago_oauth_estados"("expiraEm");
ALTER TABLE "mercado_pago_oauth_estados" ADD CONSTRAINT "mercado_pago_oauth_estados_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "usuarios"("id") ON DELETE CASCADE ON UPDATE CASCADE;
