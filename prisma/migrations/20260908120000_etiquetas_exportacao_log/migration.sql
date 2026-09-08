-- CreateTable
CREATE TABLE "Etiqueta" (
    "id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "cor" TEXT NOT NULL DEFAULT '#64748b',
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Etiqueta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadEtiqueta" (
    "leadId" TEXT NOT NULL,
    "etiquetaId" TEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadEtiqueta_pkey" PRIMARY KEY ("leadId","etiquetaId")
);

-- CreateTable
CREATE TABLE "ExportacaoLog" (
    "id" TEXT NOT NULL,
    "executadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "formato" TEXT NOT NULL,
    "registros" INTEGER NOT NULL,
    "filtros" TEXT NOT NULL,
    "resumosGerados" INTEGER NOT NULL DEFAULT 0,
    "ip" TEXT,
    "userAgent" TEXT,

    CONSTRAINT "ExportacaoLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Etiqueta_nome_key" ON "Etiqueta"("nome");

-- CreateIndex
CREATE INDEX "LeadEtiqueta_etiquetaId_idx" ON "LeadEtiqueta"("etiquetaId");

-- AddForeignKey
ALTER TABLE "LeadEtiqueta" ADD CONSTRAINT "LeadEtiqueta_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadEtiqueta" ADD CONSTRAINT "LeadEtiqueta_etiquetaId_fkey" FOREIGN KEY ("etiquetaId") REFERENCES "Etiqueta"("id") ON DELETE CASCADE ON UPDATE CASCADE;

