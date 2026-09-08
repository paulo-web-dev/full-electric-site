#!/usr/bin/env node
/*
  Teste SOMENTE LEITURA dos dois endpoints da uazapi que a exportação do
  resumo usa (lib/uazapi.ts). Serve para confirmar, na instância real, os
  nomes dos campos que o código lê — o contrato veio do spec OpenAPI da
  uazapiGO 2.0.1, e um campo diferente aqui é motivo para avisar, não para
  adaptar o código no escuro.

  Chama:
    POST /chat/find     { operator:"AND", sort:"-wa_lastMsgTimestamp", limit:3, offset:0, wa_isGroup:false }
    POST /message/find  { chatid:<primeiro chat>, limit:3, offset:0 }

  e imprime só os campos usados. Não envia mensagem, não altera nada.

  Uso:  UAZAPI_BASE_URL=https://xxx.uazapi.com UAZAPI_TOKEN=... node scripts/testar-uazapi.mjs
  Na VPS (lê o .env do container): docker compose exec app node scripts/testar-uazapi.mjs
*/

const CAMPOS_CHAT = ["wa_chatid", "phone", "wa_lastMsgTimestamp", "wa_lastMessageSender", "wa_isGroup", "name"];
const CAMPOS_MENSAGEM = ["fromMe", "messageTimestamp", "text", "messageType", "chatid"];

const base = process.env.UAZAPI_BASE_URL?.replace(/\/+$/, "");
const token = process.env.UAZAPI_TOKEN;
if (!base || !token) {
  console.error("Defina UAZAPI_BASE_URL e UAZAPI_TOKEN no ambiente. Nada foi chamado.");
  process.exit(1);
}

async function post(caminho, corpo) {
  const r = await fetch(`${base}${caminho}`, {
    method: "POST",
    headers: { token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(20_000),
  });
  const texto = await r.text();
  let json;
  try {
    json = JSON.parse(texto);
  } catch {
    json = null;
  }
  console.log(`\n${caminho} → HTTP ${r.status}`);
  if (!r.ok || json === null) {
    console.log("corpo bruto:", texto.slice(0, 800));
    throw new Error(`${caminho} falhou`);
  }
  return json;
}

function mostrarCampos(rotulo, objeto, campos) {
  console.log(`  ${rotulo}`);
  for (const c of campos) {
    const v = objeto?.[c];
    const tipo = v === undefined ? "AUSENTE" : Array.isArray(v) ? "array" : typeof v;
    const valor = v === undefined ? "" : JSON.stringify(typeof v === "string" ? v.slice(0, 60) : v);
    console.log(`    ${c.padEnd(22)} ${tipo.padEnd(9)} ${valor}`);
  }
  const extras = Object.keys(objeto ?? {}).filter((k) => !campos.includes(k));
  console.log(`    (outros ${extras.length} campos: ${extras.slice(0, 12).join(", ")}${extras.length > 12 ? "…" : ""})`);
}

function ausentes(objeto, campos) {
  return campos.filter((c) => objeto?.[c] === undefined);
}

async function main() {
  const chats = await post("/chat/find", {
    operator: "AND",
    sort: "-wa_lastMsgTimestamp",
    limit: 3,
    offset: 0,
    wa_isGroup: false,
  });
  console.log("  chaves do topo:", Object.keys(chats).join(", "));
  console.log("  pagination:", JSON.stringify(chats.pagination ?? null));
  const lista = Array.isArray(chats.chats) ? chats.chats : null;
  if (!lista) {
    console.log("  ⚠ resposta não tem `chats` como array — o código espera { chats: [...] }");
    return;
  }
  console.log(`  ${lista.length} chat(s)`);
  lista.forEach((c, i) => mostrarCampos(`chat ${i + 1}`, c, CAMPOS_CHAT));
  const faltamChat = ausentes(lista[0], ["wa_chatid", "wa_lastMsgTimestamp", "wa_lastMessageSender"]);

  const primeiro = lista[0];
  if (!primeiro?.wa_chatid) {
    console.log("\n  ⚠ primeiro chat sem wa_chatid — não dá para testar /message/find");
    return;
  }

  const msgs = await post("/message/find", { chatid: primeiro.wa_chatid, limit: 3, offset: 0 });
  console.log("  chaves do topo:", Object.keys(msgs).join(", "));
  console.log(`  returnedMessages=${msgs.returnedMessages} hasMore=${msgs.hasMore} nextOffset=${msgs.nextOffset}`);
  const mensagens = Array.isArray(msgs.messages) ? msgs.messages : null;
  if (!mensagens) {
    console.log("  ⚠ resposta não tem `messages` como array — o código espera { messages: [...] }");
    return;
  }
  mensagens.forEach((m, i) => mostrarCampos(`mensagem ${i + 1}`, m, CAMPOS_MENSAGEM));
  const faltamMsg = ausentes(mensagens[0], ["fromMe", "messageTimestamp", "text"]);

  // Ordem: o código assume da mais nova para a mais antiga
  const ts = mensagens.map((m) => Number(m.messageTimestamp)).filter(Number.isFinite);
  const decrescente = ts.every((t, i) => i === 0 || t <= ts[i - 1]);
  console.log(`\n  ordem das mensagens: ${decrescente ? "mais nova primeiro (como o código assume)" : "⚠ NÃO está da mais nova para a mais antiga"}`);
  const escala = ts[0] ? (ts[0] < 1e12 ? "segundos" : "milissegundos") : "sem timestamp";
  console.log(`  escala de messageTimestamp: ${escala} (paraData aceita as duas)`);

  const problemas = [...faltamChat.map((c) => `chat.${c}`), ...faltamMsg.map((c) => `message.${c}`)];
  console.log(
    problemas.length
      ? `\n⚠ Campos que o código usa e vieram AUSENTES: ${problemas.join(", ")}. Avise antes de mudar o código.`
      : "\n✓ Todos os campos que o código usa vieram com os nomes esperados."
  );
}

main().catch((erro) => {
  console.error(erro.message);
  process.exit(1);
});
