import type { LeadStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ehStatusValido, telefoneCanonico, paraInputDateTime } from "@/lib/crm";
import { montarIndice, casar } from "@/lib/casamentoTelefone";
import { montarCsv } from "@/lib/csv";
import {
  uazapiConfigurada,
  listarChats,
  buscarMensagens,
  chaveDoChat,
  paraData,
  ultimoFoiCliente,
  ehMensagemDeTexto,
  MAX_MENSAGENS_POR_CHAT,
  type ChatUazapi,
} from "@/lib/uazapi";
import {
  extrair,
  campoTexto,
  pausa,
  estimarCustoUsd,
  MIN_MENSAGENS,
  MENSAGENS_ENVIADAS,
  PAUSA_ENTRE_CHAMADAS_MS,
} from "@/lib/resumoConversa.mjs";

/*
  Exportação do resumo de conversas (/admin/exportar-resumo) — só servidor.

  Uma linha por lead. Fontes, nesta ordem:
  1. Lead (nome, status, etiquetas, resumoAgente, uso, follow-ups, optOut);
  2. ConversaAgente casada pelo telefone: conta mensagens (o histórico é
     podado em 16 itens — total_mensagens é "até 16") e diz quem falou por
     último (role do último item). Não há data por mensagem: a última
     mensagem é `atualizadoEm` da conversa;
  3. uazapi, SÓ para lead sem ConversaAgente (conversa atendida à mão): o
     chat dá última mensagem e quem falou; /message/find dá o total (todas
     as mensagens), quem falou por último (só mensagem de texto — reação e
     mídia sem legenda não contam) e, se o
     lead ainda não tem resumo, o histórico para gerar um com a MESMA função
     do enriquecimento (lib/resumoConversa.mjs) — gravado em resumoAgente
     para não repetir. Isso só acontece com `gerarResumos: true`, que a tela
     pede depois de mostrar o custo estimado.

  Casamento por telefone pela forma canônica (lib/casamentoTelefone.ts): o
  JID do WhatsApp omite o nono dígito para DDD >= 31. A coluna `telefone`
  sai canônica (com o 9), para o CSV que voltar casar exato.
  Conversa sem lead nunca vira linha: sem consentimento não há cadastro.
*/

export const COLUNAS = [
  "telefone",
  "nome",
  "status",
  "etiquetas",
  "resumo",
  "uso",
  "ultima_mensagem_em",
  "quem_falou_por_ultimo",
  "dias_sem_resposta",
  "total_mensagens",
  "followups_enviados",
  "opt_out",
] as const;

export type LinhaResumo = Record<(typeof COLUNAS)[number], string>;

export interface FiltrosExportacao {
  status?: LeadStatus;
  etiqueta?: "com" | "sem";
  dias?: number;
}

const DIA_MS = 24 * 60 * 60 * 1000;

export function lerFiltros(params: Record<string, string | undefined>): FiltrosExportacao {
  const f: FiltrosExportacao = {};
  if (params.status && ehStatusValido(params.status)) f.status = params.status;
  if (params.etiqueta === "com" || params.etiqueta === "sem") f.etiqueta = params.etiqueta;
  const dias = Number.parseInt(params.dias ?? "", 10);
  if (Number.isInteger(dias) && dias > 0) f.dias = dias;
  return f;
}

export function filtrosParaQuery(f: FiltrosExportacao): URLSearchParams {
  const q = new URLSearchParams();
  if (f.status) q.set("status", f.status);
  if (f.etiqueta) q.set("etiqueta", f.etiqueta);
  if (f.dias) q.set("dias", String(f.dias));
  return q;
}

/* ------------------------------------------------------------ coleta */

interface DadosConversa {
  ultima: Date | null;
  quem: "cliente" | "loja" | "";
  total: string; // número, "100+" ou ""
  fonte: "agente" | "uazapi" | "nenhuma";
}

type LeadExportavel = Awaited<ReturnType<typeof buscarLeads>>[number];

async function buscarLeads(f: FiltrosExportacao) {
  return prisma.lead.findMany({
    where: {
      ...(f.status ? { status: f.status } : {}),
      ...(f.etiqueta === "com" ? { etiquetas: { some: {} } } : {}),
      ...(f.etiqueta === "sem" ? { etiquetas: { none: {} } } : {}),
    },
    orderBy: { atualizadoEm: "desc" },
    include: {
      etiquetas: { include: { etiqueta: { select: { nome: true } } }, orderBy: { criadoEm: "asc" } },
    },
  });
}

function dadosDaConversaDoAgente(conversa: { historico: unknown; atualizadoEm: Date }): DadosConversa {
  const itens = Array.isArray(conversa.historico) ? (conversa.historico as { role?: string }[]) : [];
  const ultimo = itens[itens.length - 1];
  return {
    ultima: conversa.atualizadoEm,
    quem: ultimo?.role === "user" ? "cliente" : ultimo?.role === "assistant" ? "loja" : "",
    total: String(itens.length),
    fonte: "agente",
  };
}

function dadosDoChat(chat: ChatUazapi): DadosConversa {
  const cliente = ultimoFoiCliente(chat);
  return {
    ultima: paraData(chat.wa_lastMsgTimestamp),
    quem: cliente === null ? "" : cliente ? "cliente" : "loja",
    total: "",
    fonte: "uazapi",
  };
}

const SEM_CONVERSA: DadosConversa = { ultima: null, quem: "", total: "", fonte: "nenhuma" };

interface Coleta {
  leads: LeadExportavel[];
  conversaPorLead: Map<string, DadosConversa>;
  chatPorLead: Map<string, ChatUazapi>;
  uazapi: "ok" | "nao_configurada" | "erro";
  erroUazapi?: string;
}

async function coletar(f: FiltrosExportacao): Promise<Coleta> {
  const [leads, conversas] = await Promise.all([buscarLeads(f), prisma.conversaAgente.findMany()]);
  const indiceConversas = montarIndice(conversas, (c) => c.telefone);
  const conversaPorLead = new Map<string, DadosConversa>();
  const semConversa: LeadExportavel[] = [];

  for (const lead of leads) {
    const c = casar(indiceConversas, lead.telefone);
    if (c.tipo === "exato" || c.tipo === "canonico") {
      conversaPorLead.set(lead.id, dadosDaConversaDoAgente(c.item));
    } else {
      semConversa.push(lead);
    }
  }

  const chatPorLead = new Map<string, ChatUazapi>();
  let uazapi: Coleta["uazapi"] = uazapiConfigurada() ? "ok" : "nao_configurada";
  let erroUazapi: string | undefined;

  if (semConversa.length > 0 && uazapi === "ok") {
    try {
      const chats = (await listarChats()).filter((c) => chaveDoChat(c));
      const indiceChats = montarIndice(chats, (c) => chaveDoChat(c));
      for (const lead of semConversa) {
        const c = casar(indiceChats, lead.telefone);
        if (c.tipo === "exato" || c.tipo === "canonico") {
          chatPorLead.set(lead.id, c.item);
          conversaPorLead.set(lead.id, dadosDoChat(c.item));
        }
      }
    } catch (erro) {
      uazapi = "erro";
      erroUazapi = erro instanceof Error ? erro.message : String(erro);
      console.error("exportacao-resumo: uazapi indisponível —", erroUazapi);
    }
  }

  return { leads, conversaPorLead, chatPorLead, uazapi, erroUazapi };
}

function diasDesde(data: Date | null): number | null {
  return data ? Math.max(0, Math.floor((Date.now() - data.getTime()) / DIA_MS)) : null;
}

function passaNoFiltroDeDias(f: FiltrosExportacao, dados: DadosConversa): boolean {
  if (!f.dias) return true;
  const dias = diasDesde(dados.ultima);
  return dias !== null && dias > f.dias;
}

/* ------------------------------------------------------- preparação */

export interface Preparacao {
  total: number;
  comConversaDoAgente: number;
  comChatUazapi: number;
  semConversa: number;
  /** leads sem resumo que têm chat na uazapi — teto do que a IA geraria */
  candidatosResumo: number;
  custoEstimadoUsd: number;
  uazapi: Coleta["uazapi"];
  erroUazapi?: string;
  iaConfigurada: boolean;
}

/* Contagem para a tela, antes de baixar: banco + lista de chats, sem IA e sem mensagens */
export async function prepararExportacao(f: FiltrosExportacao): Promise<Preparacao> {
  const coleta = await coletar(f);
  const visiveis = coleta.leads.filter((l) =>
    passaNoFiltroDeDias(f, coleta.conversaPorLead.get(l.id) ?? SEM_CONVERSA)
  );
  const candidatos = visiveis.filter((l) => coleta.chatPorLead.has(l.id) && !l.resumoAgente).length;
  const porFonte = (fonte: DadosConversa["fonte"]) =>
    visiveis.filter((l) => (coleta.conversaPorLead.get(l.id) ?? SEM_CONVERSA).fonte === fonte).length;
  return {
    total: visiveis.length,
    comConversaDoAgente: porFonte("agente"),
    comChatUazapi: porFonte("uazapi"),
    semConversa: porFonte("nenhuma"),
    candidatosResumo: candidatos,
    custoEstimadoUsd: estimarCustoUsd(candidatos),
    uazapi: coleta.uazapi,
    erroUazapi: coleta.erroUazapi,
    iaConfigurada: Boolean(process.env.ANTHROPIC_API_KEY),
  };
}

/* ---------------------------------------------------------- geração */

export async function gerarLinhas(
  f: FiltrosExportacao,
  opcoes: { gerarResumos: boolean }
): Promise<{ linhas: LinhaResumo[]; resumosGerados: number; avisos: string[] }> {
  const coleta = await coletar(f);
  const avisos: string[] = [];
  if (coleta.uazapi === "erro") {
    avisos.push(
      `uazapi indisponível (${coleta.erroUazapi}); leads sem conversa do agente saíram sem dados de mensagem.`
    );
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  let resumosGerados = 0;
  let chamadasIa = 0;
  const resumoNovo = new Map<string, string>();

  // Mensagens da uazapi: total, quem falou por último e, se preciso, o histórico para o resumo
  for (const [leadId, chat] of coleta.chatPorLead) {
    const lead = coleta.leads.find((l) => l.id === leadId);
    const dados = coleta.conversaPorLead.get(leadId);
    if (!lead || !dados) continue;
    try {
      const { mensagens, haMais } = await buscarMensagens(chat.wa_chatid);
      dados.total = haMais ? `${MAX_MENSAGENS_POR_CHAT}+` : String(mensagens.length);
      const maisRecente = mensagens[0];
      if (maisRecente) {
        dados.ultima = paraData(maisRecente.messageTimestamp) ?? dados.ultima;
      }
      // Quem falou por último: só mensagem de texto. Um "joinha" do cliente na
      // resposta da loja é encerramento, não pendência — se contasse, o lead
      // entrava na lista de follow-up sem precisar.
      const ultimoTexto = mensagens.find(ehMensagemDeTexto);
      if (ultimoTexto) dados.quem = ultimoTexto.fromMe ? "loja" : "cliente";

      if (opcoes.gerarResumos && apiKey && !lead.resumoAgente) {
        // Só Conversation/ExtendedTextMessage com texto: reação e mídia sem
        // legenda não são fala (validado na instância em 08/09/2026)
        const historico = [...mensagens]
          .reverse()
          .filter(ehMensagemDeTexto)
          .map((m) => ({
            role: m.fromMe ? ("assistant" as const) : ("user" as const),
            content: (m.text ?? "").trim(),
          }));
        if (historico.length >= MIN_MENSAGENS) {
          if (chamadasIa > 0) await pausa(PAUSA_ENTRE_CHAMADAS_MS);
          chamadasIa++;
          const r = await extrair(apiKey, historico.slice(-MENSAGENS_ENVIADAS));
          const resumo = campoTexto(r.dados?.resumo, 500);
          if (resumo) {
            // Grava só o resumo (dado derivado). Nome e uso ficam com o
            // script de enriquecimento, que tem as regras de não sobrescrever.
            await prisma.lead.update({
              where: { id: lead.id },
              data: { resumoAgente: resumo, resumoAtualizado: new Date() },
            });
            resumoNovo.set(lead.id, resumo);
            resumosGerados++;
          }
        }
      }
    } catch (erro) {
      // Uma conversa com problema não derruba a exportação
      avisos.push(`${lead.telefone}: ${erro instanceof Error ? erro.message : String(erro)}`);
    }
  }

  const linhas: LinhaResumo[] = [];
  for (const lead of coleta.leads) {
    const dados = coleta.conversaPorLead.get(lead.id) ?? SEM_CONVERSA;
    if (!passaNoFiltroDeDias(f, dados)) continue;
    const dias = diasDesde(dados.ultima);
    linhas.push({
      telefone: telefoneCanonico(lead.telefone),
      nome: lead.nome,
      status: lead.status,
      etiquetas: lead.etiquetas.map((e) => e.etiqueta.nome).join(";"),
      // Sempre o resumoAgente — nunca o texto das mensagens
      resumo: resumoNovo.get(lead.id) ?? lead.resumoAgente ?? "",
      uso: lead.uso,
      ultima_mensagem_em: dados.ultima ? paraInputDateTime(dados.ultima).replace("T", " ") : "",
      quem_falou_por_ultimo: dados.quem,
      dias_sem_resposta: dias === null ? "" : String(dias),
      total_mensagens: dados.total,
      followups_enviados: String(lead.followupCount),
      opt_out: lead.optOut ? "sim" : "nao",
    });
  }

  return { linhas, resumosGerados, avisos };
}

export function linhasParaCsv(linhas: LinhaResumo[]): string {
  return montarCsv(
    [...COLUNAS],
    linhas.map((l) => COLUNAS.map((c) => l[c]))
  );
}
