-- CreateTable
CREATE TABLE "FollowupEnviado" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "telefone" TEXT NOT NULL,
    "mensagem" TEXT NOT NULL,
    "sugestao" TEXT,
    "editado" BOOLEAN NOT NULL DEFAULT false,
    "enviadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowupEnviado_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FollowupEnviado_leadId_idx" ON "FollowupEnviado"("leadId");

-- CreateIndex
CREATE INDEX "FollowupEnviado_enviadoEm_idx" ON "FollowupEnviado"("enviadoEm");

-- AddForeignKey
ALTER TABLE "FollowupEnviado" ADD CONSTRAINT "FollowupEnviado_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

