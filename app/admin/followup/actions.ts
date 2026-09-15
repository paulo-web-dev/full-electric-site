"use server";

import { revalidatePath } from "next/cache";
import { exigirSessao } from "@/lib/sessaoAdmin";
import { sugestaoParaLead, enviarFollowup, estadoRitmo, type ResultadoEnvio } from "@/lib/followupManual";
import type { EstadoRitmo } from "@/lib/followupRegras";

/* Uma sugestão por chamada. O "gerar dos 10 primeiros" da tela chama esta
   action em sequência, um lead de cada vez. */
export async function gerarSugestaoAction(
  leadId: string
): Promise<
  { ok: true; texto: string; avisos: string[]; precosPermitidos: number[] } | { ok: false; erro: string }
> {
  await exigirSessao();
  return sugestaoParaLead(String(leadId ?? "").slice(0, 40));
}

/* Um envio por chamada — não existe action de envio em lote */
export async function enviarFollowupAction(
  leadId: string,
  mensagem: string,
  sugestao: string | null
): Promise<ResultadoEnvio> {
  await exigirSessao();
  const r = await enviarFollowup(
    String(leadId ?? "").slice(0, 40),
    String(mensagem ?? ""),
    typeof sugestao === "string" ? sugestao : null
  );
  if (r.ok) {
    revalidatePath("/admin/followup");
    revalidatePath(`/admin/leads/${leadId}`);
  }
  return r;
}

export async function estadoRitmoAction(): Promise<EstadoRitmo> {
  await exigirSessao();
  return estadoRitmo();
}
