import { lerCsv } from "@/lib/csv";
import { centavosDeTexto } from "@/lib/followupRegras";

/*
  Preços vigentes — fonte AUTORITATIVA: as planilhas do Google que o agente
  do WhatsApp também lê (decisão do dono em 15/09/2026). Só servidor. Hoje
  usado só pela sugestão do follow-up manual (lib/sugestaoFollowup.ts).
  `precoBrl` em content/modelos.json NÃO é preço vigente.

  - Geral (SHEET_GERAL_ID): aba "config", linha de chave `preco_vista`.
  - H9 (SHEET_H9_ID): aba "ficha tecnica", item "Preco a vista no Pix".

  Leitura pelo endpoint gviz (planilha pública por link), em CSV, timeout de
  8 s, cache em memória de 10 min por planilha. Se a releitura falhar, o
  valor em cache ainda serve enquanto tiver menos de 1 h; passou disso, a
  planilha fica sem preço — melhor não citar valor do que citar valor velho.
  Depois de uma falha, 1 min sem tentar de novo.
  Sem o ID no .env, a planilha é ignorada.

  Atenção ao gviz: aba com nome errado devolve a PRIMEIRA aba sem erro. Por
  isso só vale a linha com a chave exata, e só valor no formato "R$ 7.690,00".
*/

const CACHE_MS = 10 * 60 * 1000;
const IDADE_MAXIMA_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 8000;
/* Depois de uma falha, espera isto antes de tentar de novo — senão, com o
   Google fora, cada carga da tela esperaria o timeout inteiro */
const ESPERA_APOS_FALHA_MS = 60 * 1000;

export interface PrecoVigente {
  /** como a IA e a tela devem chamar esse preço */
  rotulo: string;
  /** como está na planilha, ex.: "R$ 7.690,00" */
  texto: string;
  centavos: number;
}

interface Planilha {
  id: string;
  envId: "SHEET_GERAL_ID" | "SHEET_H9_ID";
  aba: string;
  chave: string;
  rotulo: string;
}

const PLANILHAS: Planilha[] = [
  { id: "geral", envId: "SHEET_GERAL_ID", aba: "config", chave: "preco_vista", rotulo: "Preço à vista no Pix (tabela geral da loja)" },
  { id: "h9", envId: "SHEET_H9_ID", aba: "ficha tecnica", chave: "Preco a vista no Pix", rotulo: "H9 à vista no Pix" },
];

interface Entrada {
  preco: PrecoVigente | null;
  lidoEm: number;
}

const cache = new Map<string, Entrada>();
const emAndamento = new Map<string, Promise<PrecoVigente | null>>();
const ultimaFalha = new Map<string, number>();

/* Primeira coluna = chave, segunda = valor (as duas abas seguem esse desenho) */
export function precoDoCsv(csv: string, chave: string, rotulo: string): PrecoVigente | null {
  for (const linha of lerCsv(csv)) {
    if ((linha[0] ?? "").trim() !== chave) continue;
    const texto = (linha[1] ?? "").trim();
    const centavos = centavosDeTexto(texto);
    return centavos === null ? null : { rotulo, texto, centavos };
  }
  return null;
}

async function lerPlanilha(p: Planilha, sheetId: string): Promise<PrecoVigente | null> {
  const url =
    `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq` +
    `?tqx=out:csv&sheet=${encodeURIComponent(p.aba)}`;
  const resposta = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (!resposta.ok) throw new Error(`planilha ${p.id} respondeu ${resposta.status}`);
  const preco = precoDoCsv(await resposta.text(), p.chave, p.rotulo);
  if (!preco) throw new Error(`planilha ${p.id}: "${p.chave}" ausente ou fora do formato R$`);
  return preco;
}

async function precoDe(p: Planilha, agora: number): Promise<PrecoVigente | null> {
  const sheetId = process.env[p.envId];
  if (!sheetId) return null;

  const guardado = cache.get(p.id);
  if (guardado && agora - guardado.lidoEm < CACHE_MS) return guardado.preco;
  // O último valor lido serve na falha só se ainda tiver menos de 1 h
  const reserva = guardado && agora - guardado.lidoEm < IDADE_MAXIMA_MS ? guardado.preco : null;
  if (agora - (ultimaFalha.get(p.id) ?? 0) < ESPERA_APOS_FALHA_MS) return reserva;

  let leitura = emAndamento.get(p.id);
  if (!leitura) {
    leitura = lerPlanilha(p, sheetId).finally(() => emAndamento.delete(p.id));
    emAndamento.set(p.id, leitura);
  }
  try {
    const preco = await leitura;
    cache.set(p.id, { preco, lidoEm: Date.now() });
    ultimaFalha.delete(p.id);
    return preco;
  } catch (erro) {
    console.error("precos:", erro instanceof Error ? erro.message : String(erro));
    ultimaFalha.set(p.id, Date.now());
    return reserva;
  }
}

/* Preços que podem ser citados agora (lista vazia = não cite valor) */
export async function precosVigentes(): Promise<PrecoVigente[]> {
  const agora = Date.now();
  const precos = await Promise.all(PLANILHAS.map((p) => precoDe(p, agora)));
  return precos.filter((p): p is PrecoVigente => p !== null);
}
