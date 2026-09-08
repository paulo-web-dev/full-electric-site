import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { COOKIE_SESSAO, tokenValido } from "@/lib/adminAuth";

/* O middleware já barra sem sessão; nas server actions este é o cinto e
   suspensório (uma action é um endpoint HTTP, chamável fora da página). */
export async function exigirSessao(): Promise<void> {
  const token = (await cookies()).get(COOKIE_SESSAO)?.value;
  if (!(await tokenValido(token, process.env.SESSION_SECRET))) {
    redirect("/admin/login");
  }
}
