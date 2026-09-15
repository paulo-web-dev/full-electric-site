/*
  Regras do follow-up manual (/admin/followup) que a tela também precisa —
  sem banco, sem env, seguro no cliente. Lógica de servidor em
  lib/followupManual.ts.

  As travas de ritmo existem por causa do ban do número. São constantes de
  código, não configuração: não exponha na interface.
*/

export const LIMITE_POR_HORA = 15;
export const LIMITE_POR_DIA = 40;
/* Janela de envio em São Paulo: das 9h até 18h59, segunda a sábado */
export const HORA_INICIO = 9;
export const HORA_FIM = 19;
/* Dois envios mais próximos que isso geram aviso (não bloqueia) */
export const AVISO_RAPIDO_MS = 30_000;
export const MAX_CARACTERES = 1000;
export const SUGESTOES_EM_LOTE = 10;

export interface EstadoRitmo {
  /** null = pode enviar; texto = por que o botão está desabilitado */
  bloqueio: string | null;
  enviadosNaHora: number;
  enviadosHoje: number;
  /** ISO do último envio (de qualquer aba/sessão) */
  ultimoEnvioEm: string | null;
}

/*
  Avisos sobre o texto, na geração e enquanto se edita. Não bloqueiam o
  envio — quem decide é a pessoa —, mas apontam o que o prompt proíbe e a
  IA às vezes faz mesmo assim.
*/
const TERMOS_LEGAIS = /\b(cnh|habilita\w*|placa|emplac\w*|ipva|licenciamento|renavam|legisla\w*|contran|detran)\b/i;
const FRASES_MORTAS = [
  "espero que esteja bem",
  "passando para saber",
  "passando pra saber",
  "ficou alguma dúvida",
  "estou à disposição",
  "qualquer coisa é só chamar",
  "é só chamar",
];

/* Valor em reais → centavos. Aceita "R$ 7.690,00", "R$ 7690", "R$7.690". */
const REAIS = /R\$\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?/gi;

function paraCentavos(inteiro: string, centavos: string | undefined): number {
  return Number(inteiro.replace(/\./g, "")) * 100 + Number(centavos ?? 0);
}

/* Célula inteira no formato R$ (planilha) → centavos, ou null */
export function centavosDeTexto(texto: string): number | null {
  const m = texto.trim().match(/^R\$\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?$/i);
  if (!m) return null;
  const c = paraCentavos(m[1], m[2]);
  return Number.isFinite(c) && c > 0 ? c : null;
}

/* Todos os valores em R$ citados num texto livre, em centavos */
export function valoresCitados(texto: string): number[] {
  return [...texto.matchAll(REAIS)].map((m) => paraCentavos(m[1], m[2]));
}

/*
  `precosPermitidos`: centavos dos preços vigentes da planilha (lib/precos.ts)
  no momento. Vazio = planilha indisponível: qualquer R$ gera aviso.
*/
export function avisosDaMensagem(texto: string, opcoes: { precosPermitidos: number[] }): string[] {
  const avisos: string[] = [];
  const minusculo = texto.toLowerCase();
  if (TERMOS_LEGAIS.test(texto)) {
    avisos.push("Menciona CNH, placa, IPVA ou legislação — tire antes de enviar.");
  }
  const citados = valoresCitados(texto);
  if (citados.length > 0 && opcoes.precosPermitidos.length === 0) {
    avisos.push("Cita um valor, mas não há preço vigente nos dados: a IA pode ter inventado.");
  } else if (citados.some((v) => !opcoes.precosPermitidos.includes(v))) {
    avisos.push("Cita um valor que não está na planilha de preços: confira antes de enviar.");
  }
  const frase = FRASES_MORTAS.find((f) => minusculo.includes(f));
  if (frase) avisos.push(`Tem frase morta: "${frase}".`);
  if (/[*_#`]|^\s*[-•]\s/m.test(texto)) avisos.push("Tem markdown ou marcador de lista.");
  if (texto.split(/\n/).filter((l) => l.trim()).length > 3) avisos.push("Passou de 3 linhas.");
  return avisos;
}
