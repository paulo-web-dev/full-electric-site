#!/usr/bin/env node
/*
  Enriquecimento de leads a partir do histórico de ConversaAgente.

  A maioria dos leads chega por anúncio click-to-WhatsApp e entra no CRM sem
  nome ("Sem nome") — mas a pessoa quase sempre se identifica no meio do papo,
  e o que ela quer fica só no texto. Este script manda o histórico para a API
  da Anthropic e grava nome, resumo e uso pretendido no Lead.

  Uso (dry-run por padrão, nada é gravado):
    node scripts/enriquecer-leads.mjs
    node scripts/enriquecer-leads.mjs --confirmar          # grava
    node scripts/enriquecer-leads.mjs --limite=5           # teto (padrão 30)
    node scripts/enriquecer-leads.mjs --telefone=41988881253  # só um, p/ depurar

  No container (a imagem copia este arquivo — ver Dockerfile):
    docker compose exec app node scripts/enriquecer-leads.mjs

  Requer ANTHROPIC_API_KEY e DATABASE_URL no ambiente. Sob demanda, sem cron.

  Regras de gravação (nunca escreve null por cima de campo existente):
  - nome: só se o atual está vazio ou é "Sem nome" (NOME_DESCONHECIDO de
    lib/agente.ts). Nome preenchido por humano nunca é sobrescrito.
  - resumoAgente: sempre que a IA devolver resumo não-nulo (dado derivado,
    reescrito a cada execução — por isso é coluna, não Nota).
  - uso: só se estiver vazio hoje ("interesse" da IA é o uso pretendido).
  - resumoAtualizado: data da análise, gravada sempre — evita reprocessar a
    mesma conversa (só volta quando ConversaAgente.atualizadoEm avançar).

  Conversa sem Lead correspondente é pulada: a pessoa não consentiu com o
  cadastro (CLAUDE.md §3.7) — o script nunca cria lead.
*/

import { PrismaClient } from "@prisma/client";
// Fonte única com lib/crm.ts (o Dockerfile copia o arquivo para a imagem)
import { telefoneChave, formatarTelefone } from "../lib/telefone.mjs";

// Prompt, modelo, limites e a chamada à API ficam em lib/resumoConversa.mjs
// — a mesma função que a exportação do resumo (/admin/exportar-resumo) usa.
import {
  MODELO,
  MIN_MENSAGENS,
  MENSAGENS_ENVIADAS,
  PAUSA_ENTRE_CHAMADAS_MS,
  campoTexto,
  custoUsd,
  extrair,
  pausa,
} from "../lib/resumoConversa.mjs";

const LIMITE_PADRAO = 30;
const NOME_DESCONHECIDO = "Sem nome"; // = NOME_DESCONHECIDO em lib/agente.ts

function argumento(prefixo) {
  const arg = process.argv.find((a) => a.startsWith(prefixo));
  return arg ? arg.slice(prefixo.length) : null;
}

async function main() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error(
      "ANTHROPIC_API_KEY ausente no ambiente. Adicione ao .env da VPS (ver .env.example) e rode de novo. Nada foi processado."
    );
    process.exit(1);
  }

  const confirmar = process.argv.includes("--confirmar");
  const limiteBruto = argumento("--limite=");
  const limite = limiteBruto ? Number.parseInt(limiteBruto, 10) : LIMITE_PADRAO;
  if (!Number.isInteger(limite) || limite < 1) {
    console.error(`--limite inválido: "${limiteBruto}". Use um inteiro maior que zero.`);
    process.exit(1);
  }
  const telefoneFiltro = argumento("--telefone=");

  const prisma = new PrismaClient();
  let analisados = 0;
  let comMudanca = 0;
  let gravados = 0;
  let erros = 0;
  let tokensEntrada = 0;
  let tokensSaida = 0;

  try {
    const where = telefoneFiltro
      ? { telefone: formatarTelefone(telefoneChave(telefoneFiltro)) }
      : {};
    const conversas = await prisma.conversaAgente.findMany({
      where,
      orderBy: { atualizadoEm: "desc" },
    });

    console.log(
      `${confirmar ? "GRAVAÇÃO" : "DRY-RUN (nada será gravado; use --confirmar)"} — ` +
        `${conversas.length} conversa(s) no banco, teto de ${limite} lead(s).\n`
    );

    for (const conversa of conversas) {
      if (analisados >= limite) break;

      const historico = Array.isArray(conversa.historico) ? conversa.historico : [];
      if (historico.length < MIN_MENSAGENS) continue;

      // Conversa sem lead = pessoa não consentiu com o cadastro. Nunca criar.
      const lead = await prisma.lead.findFirst({
        where: { telefone: conversa.telefone },
        orderBy: { criadoEm: "desc" },
      });
      if (!lead) continue;

      // Já analisada e a conversa não andou desde então: reprocessar só
      // repetiria o resultado (temperature 0) e gastaria tokens à toa.
      if (lead.resumoAtualizado && conversa.atualizadoEm <= lead.resumoAtualizado) continue;

      const nomeVazio = !lead.nome.trim() || lead.nome === NOME_DESCONHECIDO;
      const elegivel =
        nomeVazio ||
        lead.resumoAgente === null ||
        lead.resumoAtualizado === null ||
        conversa.atualizadoEm > lead.resumoAtualizado;
      if (!elegivel) continue;

      if (analisados > 0) await pausa(PAUSA_ENTRE_CHAMADAS_MS);
      analisados++;

      let extraido;
      try {
        const r = await extrair(apiKey, historico.slice(-MENSAGENS_ENVIADAS));
        tokensEntrada += r.tokensEntrada;
        tokensSaida += r.tokensSaida;
        extraido = r.dados;
      } catch (erro) {
        // Um lead problemático não aborta o lote. O continue vem ANTES do
        // update: falha de API ou JSON inválido NÃO grava resumoAtualizado,
        // então o lead volta a ser elegível na próxima execução.
        erros++;
        console.error(`✗ ${conversa.telefone}: ${erro.message}`);
        continue;
      }

      const nome = campoTexto(extraido?.nome, 120);
      const resumo = campoTexto(extraido?.resumo, 500);
      const interesse = campoTexto(extraido?.interesse, 60);

      // Nunca apaga campo existente escrevendo null por cima
      const data = {};
      if (nomeVazio && nome) data.nome = nome;
      if (resumo) data.resumoAgente = resumo;
      if (!lead.uso.trim() && interesse) data.uso = interesse;
      const mudou = Object.keys(data).length > 0;
      if (mudou) comMudanca++;

      const nomeNovo = data.nome ? `→ ${data.nome}` : "(mantido)";
      const resumoCurto = resumo ? (resumo.length > 70 ? `${resumo.slice(0, 67)}...` : resumo) : "—";
      console.log(
        `${mudou ? "•" : "="} ${conversa.telefone.padEnd(16)} ${(lead.nome || "(vazio)").padEnd(20)} ${nomeNovo.padEnd(22)} ${resumoCurto}`
      );

      if (confirmar) {
        // resumoAtualizado marca a análise mesmo sem mudança — é o que
        // impede reprocessar a mesma conversa na próxima execução
        await prisma.lead.update({
          where: { id: lead.id },
          data: { ...data, resumoAtualizado: new Date() },
        });
        if (mudou) gravados++;
      }
    }

    const custo = custoUsd(tokensEntrada, tokensSaida);
    console.log(
      `\nAnalisados: ${analisados} · com mudança: ${comMudanca} · gravados: ${gravados}` +
        `${erros ? ` · erros: ${erros}` : ""}\n` +
        `Tokens: ${tokensEntrada} entrada + ${tokensSaida} saída ≈ US$ ${custo.toFixed(4)} (${MODELO})`
    );
    if (!confirmar && comMudanca > 0) {
      console.log("Dry-run: nada foi gravado. Repita com --confirmar para gravar.");
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((erro) => {
  console.error(erro);
  process.exit(1);
});
