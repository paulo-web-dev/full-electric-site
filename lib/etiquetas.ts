import { prisma } from "@/lib/db";
import { lerCsv, indicesDoCabecalho } from "@/lib/csv";
import { telefoneChave } from "@/lib/crm";
import { montarIndice, casar } from "@/lib/casamentoTelefone";

/*
  Etiquetas de triagem (/admin/etiquetas). Só servidor.

  Aplicação em lote a partir de um CSV colado com, no mínimo, as colunas
  `telefone,etiqueta` (colunas extras são ignoradas). Fluxo em dois passos:
  `preverEtiquetas` só lê e classifica cada linha; `aplicarEtiquetas` grava o
  que a pessoa confirmou. Telefone é comparado pela forma canônica
  (lib/casamentoTelefone.ts): o CSV pode vir com 11 dígitos e o lead estar
  gravado com 10 (JID do WhatsApp sem o nono dígito). Esse casamento é
  determinístico, mas há fixos antigos com DDD >= 31 e assinante 6–9 que a
  regra converteria num celular inexistente — por isso a linha "casou pelo
  nono dígito" é um estado que a pessoa CONFIRMA na prévia, nunca aplicado
  sozinho (decisão de 08/09/2026). Mais de um lead com a mesma canônica
  (duplicado) não casa: fica marcado para a pessoa resolver.
*/

export const MAX_LINHAS_LOTE = 500;
export const MAX_NOME_ETIQUETA = 40;
export const DIAS_PARADO = 7;

export type StatusLinha =
  | "ok"
  | "etiqueta_nova"
  | "etiqueta_ja_aplicada"
  | "nono_digito"
  | "lead_nao_encontrado"
  | "telefone_ambiguo"
  | "linha_invalida"
  | "linha_repetida";

export const ROTULO_STATUS_LINHA: Record<StatusLinha, string> = {
  ok: "ok",
  etiqueta_nova: "etiqueta nova (será criada)",
  etiqueta_ja_aplicada: "etiqueta já aplicada",
  nono_digito: "casou pelo nono dígito — confirme",
  lead_nao_encontrado: "lead não encontrado",
  telefone_ambiguo: "mais de um lead com esse número (duplicado) — não aplicada",
  linha_invalida: "linha inválida (telefone ou etiqueta vazios)",
  linha_repetida: "repetida na colagem",
};

/* Linhas que "Aplicar" grava. nono_digito só com a caixa da linha marcada (na tela). */
export const STATUS_APLICAVEL: StatusLinha[] = ["ok", "etiqueta_nova", "nono_digito"];
export const STATUS_EXIGE_CONFIRMACAO: StatusLinha = "nono_digito";

export interface LinhaPreview {
  n: number;
  telefone: string;
  etiqueta: string;
  leadId: string | null;
  leadNome: string | null;
  leadTelefone: string | null;
  status: StatusLinha;
}

export interface ParEtiqueta {
  leadId: string;
  etiqueta: string;
}

/* Minúsculas, espaços únicos, tamanho máximo: "Quente " e "quente" são a mesma */
export function normalizarNomeEtiqueta(nome: string): string {
  return nome.trim().replace(/\s+/g, " ").toLowerCase().slice(0, MAX_NOME_ETIQUETA);
}

export async function preverEtiquetas(
  texto: string
): Promise<{ linhas: LinhaPreview[]; erro?: string }> {
  const matriz = lerCsv(texto);
  if (matriz.length < 2) {
    return { linhas: [], erro: "Cole um CSV com cabeçalho e ao menos uma linha (telefone,etiqueta)." };
  }
  const idx = indicesDoCabecalho(matriz[0]);
  const iTel = idx.get("telefone");
  const iEti = idx.get("etiqueta");
  if (iTel === undefined || iEti === undefined) {
    return { linhas: [], erro: "O cabeçalho precisa ter as colunas telefone e etiqueta (as outras são ignoradas)." };
  }
  const dados = matriz.slice(1);
  if (dados.length > MAX_LINHAS_LOTE) {
    return { linhas: [], erro: `Máximo de ${MAX_LINHAS_LOTE} linhas por colagem (vieram ${dados.length}). Divida o arquivo.` };
  }

  const [leads, etiquetas] = await Promise.all([
    prisma.lead.findMany({ select: { id: true, nome: true, telefone: true }, orderBy: { criadoEm: "desc" } }),
    prisma.etiqueta.findMany({ select: { nome: true, leads: { select: { leadId: true } } } }),
  ]);
  const indice = montarIndice(leads, (l) => l.telefone);
  const aplicadas = new Map(etiquetas.map((e) => [e.nome, new Set(e.leads.map((l) => l.leadId))]));
  const vistos = new Set<string>();

  const linhas: LinhaPreview[] = dados.map((linha, i) => {
    const telefone = (linha[iTel] ?? "").trim();
    const etiqueta = normalizarNomeEtiqueta(linha[iEti] ?? "");
    const base: LinhaPreview = {
      n: i + 1,
      telefone,
      etiqueta,
      leadId: null,
      leadNome: null,
      leadTelefone: null,
      status: "linha_invalida",
    };
    if (!telefone || !etiqueta || telefoneChave(telefone).length < 10) return base;

    const casamento = casar(indice, telefone);
    if (casamento.tipo === "nenhum") return { ...base, status: "lead_nao_encontrado" };
    if (casamento.tipo === "ambiguo") return { ...base, status: "telefone_ambiguo" };

    const lead = casamento.item;
    const comLead = { ...base, leadId: lead.id, leadNome: lead.nome, leadTelefone: lead.telefone };
    const chavePar = `${lead.id}|${etiqueta}`;
    if (vistos.has(chavePar)) return { ...comLead, status: "linha_repetida" };
    vistos.add(chavePar);

    const jaTem = aplicadas.get(etiqueta)?.has(lead.id) ?? false;
    if (jaTem) return { ...comLead, status: "etiqueta_ja_aplicada" };
    if (casamento.tipo === "canonico") return { ...comLead, status: "nono_digito" };
    return { ...comLead, status: aplicadas.has(etiqueta) ? "ok" : "etiqueta_nova" };
  });

  return { linhas };
}

/*
  Grava os pares confirmados. Revalida no servidor o que veio do cliente:
  lead precisa existir, nome normalizado, teto de linhas. Etiqueta que não
  existe é criada com a cor padrão do schema.
*/
export async function aplicarEtiquetas(
  pares: ParEtiqueta[]
): Promise<{ aplicadas: number; etiquetasCriadas: number; ignoradas: number }> {
  const limpos = pares
    .slice(0, MAX_LINHAS_LOTE)
    .map((p) => ({ leadId: String(p.leadId ?? "").slice(0, 40), etiqueta: normalizarNomeEtiqueta(String(p.etiqueta ?? "")) }))
    .filter((p) => p.leadId && p.etiqueta);

  const idsExistentes = new Set(
    (await prisma.lead.findMany({
      where: { id: { in: [...new Set(limpos.map((p) => p.leadId))] } },
      select: { id: true },
    })).map((l) => l.id)
  );
  const validos = limpos.filter((p) => idsExistentes.has(p.leadId));

  const nomes = [...new Set(validos.map((p) => p.etiqueta))];
  const existentes = await prisma.etiqueta.findMany({ where: { nome: { in: nomes } } });
  const porNome = new Map(existentes.map((e) => [e.nome, e.id]));
  let etiquetasCriadas = 0;
  for (const nome of nomes) {
    if (porNome.has(nome)) continue;
    const nova = await prisma.etiqueta.create({ data: { nome } });
    porNome.set(nome, nova.id);
    etiquetasCriadas++;
  }

  const resultado = validos.length
    ? await prisma.leadEtiqueta.createMany({
        data: validos.map((p) => ({ leadId: p.leadId, etiquetaId: porNome.get(p.etiqueta)! })),
        skipDuplicates: true,
      })
    : { count: 0 };

  return {
    aplicadas: resultado.count,
    etiquetasCriadas,
    ignoradas: pares.length - resultado.count,
  };
}

export interface ResumoEtiqueta {
  id: string;
  nome: string;
  cor: string;
  total: number;
  parados: number;
}

/*
  Visão por etiqueta: quantos leads e, destes, quantos parados há mais de
  7 dias — em aberto (nem vendido nem perdido), sem atualização nem nota
  no período. Nota não toca atualizadoEm, por isso a checagem dupla.
*/
export async function resumoPorEtiqueta(): Promise<ResumoEtiqueta[]> {
  const limite = new Date(Date.now() - DIAS_PARADO * 24 * 60 * 60 * 1000);
  const etiquetas = await prisma.etiqueta.findMany({
    orderBy: { nome: "asc" },
    include: {
      leads: {
        select: {
          lead: {
            select: {
              status: true,
              atualizadoEm: true,
              notas: { orderBy: { criadoEm: "desc" }, take: 1, select: { criadoEm: true } },
            },
          },
        },
      },
    },
  });
  return etiquetas.map((e) => ({
    id: e.id,
    nome: e.nome,
    cor: e.cor,
    total: e.leads.length,
    parados: e.leads.filter(({ lead }) => {
      if (lead.status === "VENDIDO" || lead.status === "PERDIDO") return false;
      const ultimaNota = lead.notas[0]?.criadoEm;
      return lead.atualizadoEm < limite && (!ultimaNota || ultimaNota < limite);
    }).length,
  }));
}
