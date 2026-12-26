-- O cliente chama o designer dele para o VIU. Cada link vale para uma conta.

-- CreateTable
CREATE TABLE IF NOT EXISTS "convites_designer" (
    "id" TEXT NOT NULL DEFAULT ('c'::text || encode(gen_random_bytes(12), 'hex'::text)),
    "tokenHash" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "usadoEm" TIMESTAMP(3),
    "usadoPorId" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "convites_designer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "convites_designer_tokenHash_key" ON "convites_designer"("tokenHash");
CREATE INDEX IF NOT EXISTS "convites_designer_clienteId_idx" ON "convites_designer"("clienteId");
CREATE INDEX IF NOT EXISTS "convites_designer_usadoPorId_idx" ON "convites_designer"("usadoPorId");

-- AddForeignKey
ALTER TABLE "convites_designer" DROP CONSTRAINT IF EXISTS "convites_designer_clienteId_fkey";
ALTER TABLE "convites_designer" ADD CONSTRAINT "convites_designer_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "usuarios"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "convites_designer" DROP CONSTRAINT IF EXISTS "convites_designer_usadoPorId_fkey";
ALTER TABLE "convites_designer" ADD CONSTRAINT "convites_designer_usadoPorId_fkey" FOREIGN KEY ("usadoPorId") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;
