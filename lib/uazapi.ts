import { telefoneChave } from "@/lib/crm";

/*
  Cliente mínimo da uazapiGO (WhatsApp) — fonte única de chamada à uazapi.
  Leitura para a exportação do resumo de conversas (lib/exportacaoResumo.ts)
  e UM envio, o do follow-up manual (lib/followupManual.ts), um clique por
  lead. Não existe envio em lote aqui, de propósito (o número já tomou ban).
  Endpoints do spec OpenAPI oficial da uazapiGO 2.0.1:

  - POST /chat/find      body { operator, sort, limit, offset, wa_isGroup… }
                         → { chats: Chat[], pagination: { hasNextPage… } }
  - POST /message/find   body { chatid, limit, offset }
                         → { messages: Message[], returnedMessages, hasMore }
                         (ordenadas da mais recente para a mais antiga)
  - POST /send/text      body { number, text, delay } — delay em ms, o
                         WhatsApp mostra "digitando..." antes de sair

  Auth: header `token` (token da instância). Base e token vêm do env
  (UAZAPI_BASE_URL, UAZAPI_TOKEN) — nunca hardcoded. Sem os dois, a
  exportação segue só com o que já está no banco.

  Timestamps: o spec diz "milissegundos" para messageTimestamp e só
  "timestamp" para wa_lastMsgTimestamp; `paraData` aceita os dois (valor
  abaixo de 1e12 é tratado como segundos).
*/

const TIMEOUT_MS = 20_000;
const PAGINA_CHATS = 200;
const MAX_CHATS = 3000; // teto de segurança na paginação
export const MAX_MENSAGENS_POR_CHAT = 100;

export interface ChatUazapi {
  /** ex.: 5541988881253@s.whatsapp.net */
  wa_chatid: string;
  phone?: string;
  name?: string;
  wa_contactName?: string;
  wa_name?: string;
  wa_isGroup?: boolean;
  wa_lastMsgTimestamp?: number;
  wa_lastMessageSender?: string;
  wa_unreadCount?: number;
}

export interface MensagemUazapi {
  chatid: string;
  fromMe: boolean;
  messageTimestamp: number;
  messageType?: string;
  text?: string;
}

export function uazapiConfigurada(): boolean {
  return Boolean(process.env.UAZAPI_BASE_URL && process.env.UAZAPI_TOKEN);
}

function config(): { base: string; token: string } {
  const base = process.env.UAZAPI_BASE_URL?.replace(/\/+$/, "");
  const token = process.env.UAZAPI_TOKEN;
  if (!base || !token) throw new Error("UAZAPI_BASE_URL/UAZAPI_TOKEN ausentes");
  return { base, token };
}

async function post<T>(caminho: string, corpo: unknown): Promise<T> {
  const { base, token } = config();
  const resposta = await fetch(`${base}${caminho}`, {
    method: "POST",
    headers: { token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!resposta.ok) {
    throw new Error(`uazapi ${caminho} respondeu ${resposta.status}`);
  }
  return (await resposta.json()) as T;
}

/* Todos os chats individuais (sem grupos), do mais recente ao mais antigo */
export async function listarChats(): Promise<ChatUazapi[]> {
  const todos: ChatUazapi[] = [];
  for (let offset = 0; offset < MAX_CHATS; offset += PAGINA_CHATS) {
    const pagina = await post<{ chats?: ChatUazapi[]; pagination?: { hasNextPage?: boolean } }>(
      "/chat/find",
      { operator: "AND", sort: "-wa_lastMsgTimestamp", limit: PAGINA_CHATS, offset, wa_isGroup: false }
    );
    const chats = (pagina.chats ?? []).filter((c) => !c.wa_isGroup && typeof c.wa_chatid === "string");
    todos.push(...chats);
    if (!pagina.pagination?.hasNextPage || chats.length === 0) break;
  }
  return todos;
}

/* Mensagens mais recentes de um chat (a API devolve da mais nova para a mais antiga) */
export async function buscarMensagens(
  chatid: string,
  limit = MAX_MENSAGENS_POR_CHAT
): Promise<{ mensagens: MensagemUazapi[]; haMais: boolean }> {
  const r = await post<{ messages?: MensagemUazapi[]; hasMore?: boolean }>("/message/find", {
    chatid,
    limit,
    offset: 0,
  });
  return { mensagens: r.messages ?? [], haMais: Boolean(r.hasMore) };
}

/* "5541988881253@s.whatsapp.net" → chave nacional "41988881253" ("" se não for telefone) */
export function chaveDoChat(chat: Pick<ChatUazapi, "wa_chatid" | "phone">): string {
  if (chat.wa_chatid.endsWith("@g.us")) return "";
  const doPhone = (chat.phone ?? "").replace(/\D/g, "");
  const doId = chat.wa_chatid.split("@")[0] ?? "";
  const bruto = doPhone.length >= 10 ? doPhone : doId;
  if (!/^\d{10,13}$/.test(bruto)) return "";
  return telefoneChave(bruto);
}

/*
  Tipos de mensagem que são fala de verdade. Reação ("👍" em ReactionMessage),
  imagem sem legenda (ImageMessage com text vazio), áudio, sticker etc. não
  entram no histórico enviado para resumo — poluem o texto sem dizer nada.
  Comparação sem diferenciar maiúsculas: a instância devolve PascalCase.
*/
const TIPOS_COM_TEXTO = ["conversation", "extendedtextmessage"];

export function ehMensagemDeTexto(m: Pick<MensagemUazapi, "messageType" | "text">): boolean {
  const tipo = (m.messageType ?? "").toLowerCase();
  return TIPOS_COM_TEXTO.includes(tipo) && typeof m.text === "string" && m.text.trim().length > 0;
}

export function paraData(timestamp: number | undefined): Date | null {
  if (!timestamp || !Number.isFinite(timestamp)) return null;
  return new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp);
}

/* Última mensagem foi do cliente ou da loja? (o chat id é o número do cliente) */
export function ultimoFoiCliente(chat: ChatUazapi): boolean | null {
  if (!chat.wa_lastMessageSender) return null;
  const remetente = telefoneChave(chat.wa_lastMessageSender.split("@")[0] ?? "");
  const cliente = chaveDoChat(chat);
  return Boolean(remetente && cliente && remetente === cliente);
}

/* ------------------------------------------------------------- envio */

const TIMEOUT_ENVIO_MS = 30_000; // cobre o delay de digitação com folga

export type ResultadoEnvioUazapi =
  | { ok: true }
  /** `incerto`: não houve resposta — a mensagem pode ter saído */
  | { ok: false; erro: string; incerto: boolean };

/*
  Um texto para um número (55 + DDD + número, só dígitos). Não lança: quem
  chama só grava o envio com `ok: true`.
*/
export async function enviarTexto(numero: string, texto: string, delayMs: number): Promise<ResultadoEnvioUazapi> {
  if (!uazapiConfigurada()) {
    return { ok: false, erro: "uazapi não configurada (UAZAPI_BASE_URL e UAZAPI_TOKEN).", incerto: false };
  }
  const { base, token } = config();
  let resposta: Response;
  try {
    resposta = await fetch(`${base}/send/text`, {
      method: "POST",
      headers: { token, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ number: numero, text: texto, delay: delayMs }),
      signal: AbortSignal.timeout(TIMEOUT_ENVIO_MS),
      cache: "no-store",
    });
  } catch (erro) {
    const tempo = erro instanceof Error && (erro.name === "TimeoutError" || erro.name === "AbortError");
    return tempo
      ? {
          ok: false,
          erro: `A uazapi não respondeu em ${TIMEOUT_ENVIO_MS / 1000} s. A mensagem pode ter saído: confira no WhatsApp antes de tentar de novo.`,
          incerto: true,
        }
      : { ok: false, erro: `Sem conexão com a uazapi (${erro instanceof Error ? erro.message : String(erro)}).`, incerto: false };
  }

  if (!resposta.ok) {
    const corpo = await resposta.text().catch(() => "");
    let detalhe = corpo.slice(0, 300);
    try {
      const json = JSON.parse(corpo) as { error?: string; message?: string };
      detalhe = json.error ?? json.message ?? detalhe;
    } catch {
      // corpo não é JSON: fica o texto cru
    }
    return { ok: false, erro: `uazapi respondeu ${resposta.status}${detalhe ? `: ${detalhe}` : ""}`, incerto: false };
  }
  return { ok: true };
}
