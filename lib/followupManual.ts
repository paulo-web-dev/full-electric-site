import type { LeadStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ehStatusValido, telefoneChave, telefoneCanonico, formatarTelefone } from "@/lib/crm";
import { montarIndice, casar } from "@/lib/casamentoTelefone";
import { MAX_FOLLOWUPS, telefoneE164 } from "@/lib/agente";
import { MIN_MENSAGENS } from "@/lib/resumoConversa.mjs";
import { enviarTexto, uazapiConfigurada } from "@/lib/uazapi";
import { fimDaPausa, lerHistorico, podarHistorico } from "@/lib/conversaAgente";
import { gerarSugestao } from "@/lib/sugestaoFollowup";
import {
  LIMITE_POR_HORA,
  LIMITE_POR_DIA,
  HORA_INICIO,
  HORA_FIM,
  MAX_CARACTERES,
  type EstadoRitmo,
} from "@/lib/followupRegras";

/*
  Follow-up manual assistido (/admin/followup) — só servidor.

  A pessoa lê o resumo, gera (ou escreve) a mensagem, edita e envia UM lead
  por clique. Não há envio em lote, agendamento nem cron: o número já tomou
  ban. As travas de ritmo (lib/followupRegras.ts) valem aqui no servidor,
  não só no botão.

  Elegível:
  - optOut = false, followupCount < 3 (o mesmo contador do agente: a
    política promete até 3 retomadas no total), status fora de
    VENDIDO/PERDIDO;
  - nenhum FollowupEnviado nas últimas 48 h — nem para o lead, nem para o
    mesmo WhatsApp (lead duplicado);
  - ConversaAgente casada pelo telefone (exato ou nono dígito) com 4+
    mensagens;
  - 2+ dias sem movimento. Movimento = a mais recente entre a última
    mensagem da conversa (ConversaAgente.atualizadoEm) e o último follow-up
    (Lead.ultimoFollowup, que o agente também grava) — assim um follow-up
    automático de ontem não ganha um manual hoje por cima.

  Prioridade: status mais adiantado primeiro (negociando → test drive →
  contatado → novo), depois quem recebeu menos follow-ups, depois quem está
  parado há menos tempo (conversa mais quente).
*/

const DIA_MS = 24 * 60 * 60 * 1000;
const HORA_MS = 60 * 60 * 1000;
const INTERVALO_MANUAL_MS = 48 * HORA_MS;
const MIN_DIAS_PARADO = 2;
const FUSO = "America/Sao_Paulo";

export const DELAY_DIGITANDO_MS = 4000;
export const PAUSA_AGENTE_MINUTOS = 120;
export const NOTA_FOLLOWUP_MANUAL = "[follow-up manual]";

const PESO_STATUS: Record<LeadStatus, number> = {
  NEGOCIANDO: 0,
  TEST_DRIVE_AGENDADO: 1,
  CONTATADO: 2,
  NOVO: 3,
  VENDIDO: 9,
  PERDIDO: 9,
};

const STATUS_FORA: LeadStatus[] = ["VENDIDO", "PERDIDO"];

/* ------------------------------------------------------------ filtros */

export interface FiltrosFollowup {
  status?: LeadStatus;
  etiqueta?: string; // id
  dias?: number; // mínimo de dias parado (acima dos 2 da regra)
}

export function lerFiltrosFollowup(params: Record<string, string | undefined>): FiltrosFollowup {
  const f: FiltrosFollowup = {};
  if (params.status && ehStatusValido(params.status) && !STATUS_FORA.includes(params.status)) {
    f.status = params.status;
  }
  if (params.etiqueta) f.etiqueta = params.etiqueta.slice(0, 40);
  const dias = Number.parseInt(params.dias ?? "", 10);
  if (Number.isInteger(dias) && dias > MIN_DIAS_PARADO && dias <= 365) f.dias = dias;
  return f;
}

/* ------------------------------------------------------------ elegíveis */

export interface CardFollowup {
  leadId: string;
  nome: string;
  telefone: string;
  telefoneE164: string;
  status: LeadStatus;
  etiquetas: { nome: string; cor: string }[];
  diasParado: number;
  totalMensagens: number;
  followupsEnviados: number;
  resumo: string | null;
  uso: string;
  /** a última fala do histórico foi da pessoa (pode estar esperando resposta) */
  ultimaFalaDoCliente: boolean;
  /** casou com a conversa só pela forma com o nono dígito — conferir */
  casouPeloNonoDigito: boolean;
  /** outro card da lista tem o mesmo WhatsApp (lead duplicado) */
  duplicadoDe: string | null;
}

function diasDesde(data: Date, agora: number): number {
  return Math.max(0, Math.floor((agora - data.getTime()) / DIA_MS));
}

/* Telefones que tiveram follow-up manual nas últimas 48 h, pela forma canônica */
async function canonicosComEnvioRecente(agora: number): Promise<Set<string>> {
  const recentes = await prisma.followupEnviado.findMany({
    where: { enviadoEm: { gte: new Date(agora - INTERVALO_MANUAL_MS) } },
    select: { telefone: true },
  });
  return new Set(recentes.map((r) => telefoneCanonico(r.telefone)));
}

export async function listarElegiveis(f: FiltrosFollowup): Promise<CardFollowup[]> {
  const agora = Date.now();
  const [leads, conversas, recentes] = await Promise.all([
    prisma.lead.findMany({
      where: {
        optOut: false,
        followupCount: { lt: MAX_FOLLOWUPS },
        status: f.status ? f.status : { notIn: STATUS_FORA },
        followupsEnviados: { none: { enviadoEm: { gte: new Date(agora - INTERVALO_MANUAL_MS) } } },
        ...(f.etiqueta ? { etiquetas: { some: { etiquetaId: f.etiqueta } } } : {}),
      },
      include: {
        etiquetas: {
          include: { etiqueta: { select: { nome: true, cor: true } } },
          orderBy: { criadoEm: "asc" },
        },
      },
    }),
    prisma.conversaAgente.findMany({ select: { id: true, telefone: true, historico: true, atualizadoEm: true } }),
    canonicosComEnvioRecente(agora),
  ]);

  const indice = montarIndice(conversas, (c) => c.telefone);
  const cards: (CardFollowup & { conversaId: string })[] = [];

  for (const lead of leads) {
    if (recentes.has(telefoneCanonico(lead.telefone))) continue;
    const c = casar(indice, lead.telefone);
    if (c.tipo !== "exato" && c.tipo !== "canonico") continue;
    const historico = lerHistorico(c.item.historico);
    if (historico.length < MIN_MENSAGENS) continue;

    const movimento = Math.max(c.item.atualizadoEm.getTime(), lead.ultimoFollowup?.getTime() ?? 0);
    const diasParado = diasDesde(new Date(movimento), agora);
    if (diasParado < (f.dias ?? MIN_DIAS_PARADO)) continue;

    cards.push({
      conversaId: c.item.id,
      leadId: lead.id,
      nome: lead.nome,
      telefone: lead.telefone,
      telefoneE164: telefoneE164(lead.telefone),
      status: lead.status,
      etiquetas: lead.etiquetas.map((e) => e.etiqueta),
      diasParado,
      totalMensagens: historico.length,
      followupsEnviados: lead.followupCount,
      resumo: lead.resumoAgente,
      uso: lead.uso,
      ultimaFalaDoCliente: historico[historico.length - 1]?.role === "user",
      casouPeloNonoDigito: c.tipo === "canonico",
      duplicadoDe: null,
    });
  }

  cards.sort(
    (a, b) =>
      PESO_STATUS[a.status] - PESO_STATUS[b.status] ||
      a.followupsEnviados - b.followupsEnviados ||
      a.diasParado - b.diasParado
  );

  // Dois leads na mesma conversa = o mesmo WhatsApp: marca o segundo
  const primeiroPorConversa = new Map<string, string>();
  return cards.map(({ conversaId, ...card }) => {
    const primeiro = primeiroPorConversa.get(conversaId);
    if (primeiro === undefined) primeiroPorConversa.set(conversaId, card.nome);
    return { ...card, duplicadoDe: primeiro ?? null };
  });
}

/* ------------------------------------------------------------- ritmo */

function partesSaoPaulo(data: Date): { ano: string; mes: string; dia: string; hora: number; semana: string } {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: FUSO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(data);
  const v = (t: string) => partes.find((p) => p.type === t)?.value ?? "";
  return { ano: v("year"), mes: v("month"), dia: v("day"), hora: Number(v("hour")), semana: v("weekday") };
}

export async function estadoRitmo(): Promise<EstadoRitmo> {
  const agora = new Date();
  const sp = partesSaoPaulo(agora);
  // São Paulo sem horário de verão (UTC-3), como em lib/crm.ts
  const inicioDoDia = new Date(`${sp.ano}-${sp.mes}-${sp.dia}T00:00:00-03:00`);
  const umaHoraAtras = new Date(agora.getTime() - HORA_MS);

  const [naHora, hoje, ultimo] = await Promise.all([
    prisma.followupEnviado.findMany({
      where: { enviadoEm: { gte: umaHoraAtras } },
      orderBy: { enviadoEm: "asc" },
      select: { enviadoEm: true },
    }),
    prisma.followupEnviado.count({ where: { enviadoEm: { gte: inicioDoDia } } }),
    prisma.followupEnviado.findFirst({ orderBy: { enviadoEm: "desc" }, select: { enviadoEm: true } }),
  ]);

  let bloqueio: string | null = null;
  if (sp.semana === "Sun" || sp.hora < HORA_INICIO || sp.hora >= HORA_FIM) {
    bloqueio = `Fora do horário de envio: das ${HORA_INICIO}h às ${HORA_FIM}h, de segunda a sábado.`;
  } else if (hoje >= LIMITE_POR_DIA) {
    bloqueio = `Limite do dia atingido (${LIMITE_POR_DIA} envios). Volte amanhã.`;
  } else if (naHora.length >= LIMITE_POR_HORA) {
    // Libera quando o envio mais antigo da janela completar 1 hora
    const libera = naHora[naHora.length - LIMITE_POR_HORA].enviadoEm.getTime() + HORA_MS;
    const minutos = Math.max(1, Math.ceil((libera - agora.getTime()) / 60_000));
    bloqueio = `Limite da hora atingido, volte em ${minutos} min.`;
  }

  return {
    bloqueio,
    enviadosNaHora: naHora.length,
    enviadosHoje: hoje,
    ultimoEnvioEm: ultimo?.enviadoEm.toISOString() ?? null,
  };
}

/* ------------------------------------------------------------ sugestão */

export async function sugestaoParaLead(leadId: string) {
  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    include: { etiquetas: { include: { etiqueta: { select: { nome: true } } } } },
  });
  if (!lead) return { ok: false as const, erro: "Lead não encontrado." };
  if (!lead.resumoAgente) {
    return { ok: false as const, erro: "Este lead não tem resumo da conversa. Gere em Exportar resumo." };
  }

  const conversa = await conversaDoLead(lead.telefone);
  const movimento = Math.max(conversa?.atualizadoEm.getTime() ?? 0, lead.ultimoFollowup?.getTime() ?? 0);
  return gerarSugestao({
    nome: lead.nome,
    resumo: lead.resumoAgente,
    uso: lead.uso,
    etiquetas: lead.etiquetas.map((e) => e.etiqueta.nome),
    diasParado: movimento ? diasDesde(new Date(movimento), Date.now()) : 0,
  });
}

/* ConversaAgente do lead: busca pelas duas formas (com e sem o nono dígito) e casa como a lista */
async function conversaDoLead(telefone: string) {
  const chave = telefoneChave(telefone);
  const canonico = telefoneCanonico(chave);
  const semNono = canonico.length === 11 ? canonico.slice(0, 2) + canonico.slice(3) : canonico;
  const formas = [...new Set([chave, canonico, semNono].map((t) => formatarTelefone(t)))];
  const candidatas = await prisma.conversaAgente.findMany({ where: { telefone: { in: formas } } });
  const c = casar(montarIndice(candidatas, (x) => x.telefone), telefone);
  return c.tipo === "exato" || c.tipo === "canonico" ? c.item : null;
}

/* ---------------------------------------------------------------- envio */

export type ResultadoEnvio =
  | { ok: true; enviadoEm: string; segundosDesdeAnterior: number | null; ritmo: EstadoRitmo }
  | {
      ok: false;
      erro: string;
      /** lead não pode mais receber (opt-out, limite, 48 h): tirar da lista */
      remover?: boolean;
      /** a mensagem saiu mas o registro falhou */
      enviadaSemRegistro?: boolean;
      ritmo?: EstadoRitmo;
    };

/*
  Um envio por vez no processo: a checagem de ritmo e a gravação não se
  cruzam entre duas abas. O site roda em um container só (como o rate limit
  de lib/rateLimit.ts).
*/
let fila: Promise<unknown> = Promise.resolve();
function emSerie<T>(tarefa: () => Promise<T>): Promise<T> {
  const resultado = fila.then(tarefa, tarefa);
  fila = resultado.catch(() => undefined);
  return resultado;
}

export function enviarFollowup(leadId: string, mensagemBruta: string, sugestaoBruta: string | null): Promise<ResultadoEnvio> {
  return emSerie(async () => {
    const mensagem = mensagemBruta.trim();
    const sugestao = sugestaoBruta?.trim().slice(0, MAX_CARACTERES * 2) || null;
    if (!mensagem) return { ok: false, erro: "A mensagem está vazia." };
    if (mensagem.length > MAX_CARACTERES) {
      return { ok: false, erro: `A mensagem passou de ${MAX_CARACTERES} caracteres.` };
    }
    if (!uazapiConfigurada()) {
      return { ok: false, erro: "uazapi não configurada (UAZAPI_BASE_URL e UAZAPI_TOKEN no .env)." };
    }

    const ritmo = await estadoRitmo();
    if (ritmo.bloqueio) return { ok: false, erro: ritmo.bloqueio, ritmo };

    // 1. Rechecagem no banco — a lista pode ter carregado há tempo
    const lead = await prisma.lead.findUnique({
      where: { id: leadId },
      select: { id: true, nome: true, telefone: true, optOut: true, status: true, followupCount: true },
    });
    if (!lead) return { ok: false, erro: "Lead não encontrado (foi excluído?).", remover: true };
    if (lead.optOut) {
      return {
        ok: false,
        erro: `${lead.nome} pediu para não ser mais contatado depois que a lista carregou. Nada foi enviado.`,
        remover: true,
      };
    }
    if (STATUS_FORA.includes(lead.status)) {
      return { ok: false, erro: "O lead foi marcado como vendido ou perdido. Nada foi enviado.", remover: true };
    }
    if (lead.followupCount >= MAX_FOLLOWUPS) {
      return { ok: false, erro: `O lead já recebeu ${MAX_FOLLOWUPS} follow-ups. Nada foi enviado.`, remover: true };
    }
    const agora = Date.now();
    if ((await canonicosComEnvioRecente(agora)).has(telefoneCanonico(lead.telefone))) {
      return { ok: false, erro: "Este WhatsApp já recebeu follow-up nas últimas 48 h. Nada foi enviado.", remover: true };
    }
    const conversa = await conversaDoLead(lead.telefone);
    if (!conversa) return { ok: false, erro: "Conversa do lead não encontrada. Nada foi enviado.", remover: true };
    const numero = telefoneE164(lead.telefone);
    if (!numero) return { ok: false, erro: "Telefone do lead inválido. Nada foi enviado." };

    // 2. Envio. Falhou → não grava nada, dá para tentar de novo
    const envio = await enviarTexto(numero, mensagem, DELAY_DIGITANDO_MS);
    if (!envio.ok) return { ok: false, erro: envio.erro };

    // 3–5. Registro, pausa do agente e histórico, juntos
    const enviadoEm = new Date();
    try {
      await prisma.$transaction(async (tx) => {
        await tx.followupEnviado.create({
          data: {
            leadId: lead.id,
            telefone: lead.telefone,
            mensagem,
            sugestao,
            // Sem sugestão = escrita à mão: não é o texto da IA
            editado: sugestao === null || sugestao !== mensagem,
            enviadoEm,
          },
        });
        await tx.lead.update({
          where: { id: lead.id },
          data: {
            followupCount: { increment: 1 },
            ultimoFollowup: enviadoEm,
            notas: { create: { texto: `${NOTA_FOLLOWUP_MANUAL} ${mensagem}` } },
          },
        });
        // Relê dentro da transação: o agente pode ter gravado entre a busca e aqui
        const atual = await tx.conversaAgente.findUnique({ where: { id: conversa.id } });
        if (atual) {
          const fimPausa = fimDaPausa(PAUSA_AGENTE_MINUTOS, enviadoEm.getTime());
          // Não encurta uma pausa maior que já esteja valendo
          const pausadoAte = new Date(Math.max(fimPausa.getTime(), atual.pausadoAte?.getTime() ?? 0));
          const historico = podarHistorico([
            ...lerHistorico(atual.historico),
            { role: "assistant", content: mensagem },
          ]);
          await tx.conversaAgente.update({ where: { id: atual.id }, data: { pausadoAte, historico } });
        }
      });
    } catch (erro) {
      console.error("followup manual: mensagem enviada, registro falhou —", erro);
      return {
        ok: false,
        enviadaSemRegistro: true,
        remover: true,
        erro:
          "A mensagem SAIU pelo WhatsApp, mas o registro falhou (banco). Não envie de novo. " +
          "Anote na ficha do lead e pause o assistente à mão.",
      };
    }

    const anterior = ritmo.ultimoEnvioEm ? new Date(ritmo.ultimoEnvioEm).getTime() : null;
    return {
      ok: true,
      enviadoEm: enviadoEm.toISOString(),
      segundosDesdeAnterior: anterior === null ? null : Math.round((enviadoEm.getTime() - anterior) / 1000),
      ritmo: await estadoRitmo(),
    };
  });
}
