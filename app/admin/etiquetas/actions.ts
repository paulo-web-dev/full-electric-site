"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { exigirSessao } from "@/lib/sessaoAdmin";
import {
  preverEtiquetas,
  aplicarEtiquetas,
  type LinhaPreview,
  type ParEtiqueta,
} from "@/lib/etiquetas";

/* Passo 1: só lê e classifica — nada é gravado */
export async function preverEtiquetasAction(
  texto: string
): Promise<{ linhas: LinhaPreview[]; erro?: string }> {
  await exigirSessao();
  return preverEtiquetas(String(texto ?? "").slice(0, 200_000));
}

/* Passo 2: grava os pares que a pessoa confirmou na pré-visualização */
export async function aplicarEtiquetasAction(
  pares: ParEtiqueta[]
): Promise<{ aplicadas: number; etiquetasCriadas: number; ignoradas: number }> {
  await exigirSessao();
  const resultado = await aplicarEtiquetas(Array.isArray(pares) ? pares : []);
  revalidatePath("/admin/etiquetas");
  revalidatePath("/admin/leads");
  return resultado;
}

/* Tira uma etiqueta de um lead (ficha). A etiqueta em si continua existindo. */
export async function removerEtiquetaDoLead(formData: FormData): Promise<void> {
  await exigirSessao();
  const leadId = String(formData.get("leadId") ?? "").slice(0, 40);
  const etiquetaId = String(formData.get("etiquetaId") ?? "").slice(0, 40);
  if (!leadId || !etiquetaId) return;

  await prisma.leadEtiqueta.deleteMany({ where: { leadId, etiquetaId } });
  revalidatePath(`/admin/leads/${leadId}`);
  revalidatePath("/admin/leads");
  revalidatePath("/admin/etiquetas");
}
