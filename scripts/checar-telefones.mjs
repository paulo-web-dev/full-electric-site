#!/usr/bin/env node
/*
  Checagem SOMENTE LEITURA dos telefones com 10 dígitos. Não altera nada.

  Contexto (08/09/2026): o JID do WhatsApp omite o nono dígito dos
  celulares de DDD >= 31 e mantém para DDD 11–30. Por isso leads de 41/42
  vindos do agente chegam com 10 dígitos e os de 11/15 com 11 — não é dado
  perdido. A comparação entre fontes usa telefoneCanonico
  (lib/telefone.mjs), que insere o 9 quando cabe. Este script responde:

  1. Lead.telefone por origem: quantos com 10 e com 11 dígitos;
  2. Os de 10 dígitos, por DDD: quantos são celular (assinante 6–9, ganham
     o 9 na forma canônica), quantos fixo (2–5) e quantos são anomalia
     (DDD <= 30 com 10 dígitos — o JID deveria ter mantido o 9);
  3. ConversaAgente.telefone: mesma abertura;
  4. Lead ↔ ConversaAgente com a mesma canônica e chaves brutas diferentes;
  5. Leads duplicados: mesma canônica em mais de um lead (site com 11 ×
     WhatsApp com 10).

  Uso na VPS:  docker compose exec app node scripts/checar-telefones.mjs
  Requer DATABASE_URL.
*/

import { PrismaClient } from "@prisma/client";
import { telefoneChave, telefoneCanonico } from "../lib/telefone.mjs";

const prisma = new PrismaClient();

function porTamanho(chaves) {
  const c = {};
  for (const k of chaves) c[k.length] = (c[k.length] ?? 0) + 1;
  return c;
}

function classificar10(chave) {
  const ddd = Number(chave.slice(0, 2));
  if (ddd <= 30) return "anomalia (DDD <= 30 com 10 dígitos)";
  if (/[6-9]/.test(chave[2])) return "celular sem o 9 (canônico ganha o 9)";
  if (/[2-5]/.test(chave[2])) return "fixo (fica como está)";
  return "assinante fora de 2–9";
}

function aberturaDos10(chaves) {
  const porDdd = new Map();
  for (const k of chaves.filter((c) => c.length === 10)) {
    const ddd = k.slice(0, 2);
    const classe = classificar10(k);
    const m = porDdd.get(ddd) ?? new Map();
    m.set(classe, (m.get(classe) ?? 0) + 1);
    porDdd.set(ddd, m);
  }
  if (porDdd.size === 0) return ["   nenhum com 10 dígitos"];
  const linhas = [];
  for (const [ddd, m] of [...porDdd].sort()) {
    for (const [classe, n] of m) linhas.push(`   DDD ${ddd}: ${String(n).padStart(3)} ${classe}`);
  }
  return linhas;
}

async function main() {
  const leads = await prisma.lead.findMany({
    select: { id: true, nome: true, telefone: true, origem: true, criadoEm: true },
    orderBy: { criadoEm: "asc" },
  });
  const conversas = await prisma.conversaAgente.findMany({ select: { telefone: true } });

  console.log(`Leads: ${leads.length} · Conversas do agente: ${conversas.length}\n`);

  console.log("1) Lead.telefone por origem, tamanho da chave (dígitos sem +55):");
  const porOrigem = new Map();
  for (const l of leads) {
    const o = porOrigem.get(l.origem) ?? [];
    o.push(telefoneChave(l.telefone));
    porOrigem.set(l.origem, o);
  }
  for (const [origem, chaves] of porOrigem) {
    console.log(`   ${origem.padEnd(22)} ${JSON.stringify(porTamanho(chaves))}`);
  }

  console.log("\n2) Leads com 10 dígitos, por DDD:");
  console.log(aberturaDos10(leads.map((l) => telefoneChave(l.telefone))).join("\n"));

  console.log("\n3) ConversaAgente.telefone:");
  const chavesConversas = conversas.map((c) => telefoneChave(c.telefone));
  console.log(`   por tamanho: ${JSON.stringify(porTamanho(chavesConversas))}`);
  console.log(aberturaDos10(chavesConversas).join("\n"));

  console.log("\n4) Lead ↔ ConversaAgente: mesma canônica, chave bruta diferente:");
  const conversasPorCanonico = new Map();
  for (const k of chavesConversas) {
    const c = telefoneCanonico(k);
    conversasPorCanonico.set(c, [...(conversasPorCanonico.get(c) ?? []), k]);
  }
  let divergentes = 0;
  for (const l of leads) {
    const k = telefoneChave(l.telefone);
    for (const kc of conversasPorCanonico.get(telefoneCanonico(k)) ?? []) {
      if (kc !== k) {
        divergentes++;
        console.log(`   lead ${k} [${l.origem}] × conversa ${kc}  → canônico ${telefoneCanonico(k)}`);
      }
    }
  }
  if (!divergentes) console.log("   nenhum — quando as duas tabelas têm o mesmo número, têm a mesma chave");

  console.log("\n5) Leads duplicados (mesma canônica em mais de um lead):");
  const leadsPorCanonico = new Map();
  for (const l of leads) {
    const c = telefoneCanonico(l.telefone);
    leadsPorCanonico.set(c, [...(leadsPorCanonico.get(c) ?? []), l]);
  }
  let duplicados = 0;
  for (const [canonico, grupo] of leadsPorCanonico) {
    if (grupo.length > 1) {
      duplicados++;
      console.log(
        `   ${canonico}: ${grupo.map((g) => `${telefoneChave(g.telefone)} [${g.origem}] ${g.nome}`).join("  ×  ")}`
      );
    }
  }
  if (!duplicados) console.log("   nenhum");

  console.log("\nNada foi alterado.");
}

main()
  .catch((erro) => {
    console.error(erro);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
