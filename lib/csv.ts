/*
  CSV mínimo (RFC 4180), sem dependência: separador vírgula, aspas duplas em
  campo com vírgula, aspas ou quebra de linha, quebra CRLF. Usado pela
  exportação do resumo de conversas (/admin/exportar-resumo) e pela leitura
  do CSV colado em /admin/etiquetas. (A exportação de leads para Excel, em
  /api/admin/leads/export, segue com ";" e BOM — público diferente.)
*/

export function escaparCelulaCsv(valor: string | number | null | undefined): string {
  const texto = valor === null || valor === undefined ? "" : String(valor);
  return /[",\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

export function montarCsv(cabecalho: string[], linhas: (string | number | null | undefined)[][]): string {
  return [cabecalho, ...linhas].map((l) => l.map(escaparCelulaCsv).join(",")).join("\r\n") + "\r\n";
}

/*
  Lê um CSV colado (com ou sem aspas) em matriz de células. Aceita "," e
  ";" como separador — detectado pela primeira linha — porque um CSV que
  passou pelo Excel pt-BR volta com ";". Linhas vazias são descartadas.
*/
export function lerCsv(texto: string): string[][] {
  const semBom = texto.replace(/^﻿/, "");
  const primeiraLinha = semBom.split(/\r?\n/, 1)[0] ?? "";
  const separador = contarForaDeAspas(primeiraLinha, ";") > contarForaDeAspas(primeiraLinha, ",") ? ";" : ",";

  const linhas: string[][] = [];
  let linha: string[] = [];
  let celula = "";
  let entreAspas = false;

  for (let i = 0; i < semBom.length; i++) {
    const c = semBom[i];
    if (entreAspas) {
      if (c === '"') {
        if (semBom[i + 1] === '"') {
          celula += '"';
          i++;
        } else {
          entreAspas = false;
        }
      } else {
        celula += c;
      }
      continue;
    }
    if (c === '"') {
      entreAspas = true;
    } else if (c === separador) {
      linha.push(celula);
      celula = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && semBom[i + 1] === "\n") i++;
      linha.push(celula);
      celula = "";
      if (linha.some((v) => v.trim() !== "")) linhas.push(linha);
      linha = [];
    } else {
      celula += c;
    }
  }
  linha.push(celula);
  if (linha.some((v) => v.trim() !== "")) linhas.push(linha);
  return linhas;
}

function contarForaDeAspas(linha: string, caractere: string): number {
  let dentro = false;
  let n = 0;
  for (const c of linha) {
    if (c === '"') dentro = !dentro;
    else if (!dentro && c === caractere) n++;
  }
  return n;
}

/*
  Cabeçalho → índice, sem diferenciar maiúsculas, acento ou espaço
  ("Etiqueta", "etiqueta ", "ETIQUETA" são a mesma coluna).
*/
export function indicesDoCabecalho(cabecalho: string[]): Map<string, number> {
  const mapa = new Map<string, number>();
  cabecalho.forEach((nome, i) => {
    const chave = normalizarNomeDeColuna(nome);
    if (chave && !mapa.has(chave)) mapa.set(chave, i);
  });
  return mapa;
}

export function normalizarNomeDeColuna(nome: string): string {
  return nome
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}
