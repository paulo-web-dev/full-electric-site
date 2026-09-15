/*
  Regras do estado de conversa do agente (model ConversaAgente) — fonte
  única. Usada pela rota do agente (/api/agent/conversas) e pelo follow-up
  manual (lib/followupManual.ts), que pausa o agente e acrescenta a mensagem
  enviada ao histórico. Mudou a poda ou a pausa aqui, muda nos dois.
*/

export const MAX_ITENS_HISTORICO = 16;
export const MAX_BYTES_HISTORICO = 100 * 1024;
export const MIN_PAUSA_MINUTOS = 1;
export const MAX_PAUSA_MINUTOS = 1440; // 24 h

export const ROLES_VALIDOS = ["user", "assistant"] as const;

/* `type` (não `interface`): ganha a index signature implícita que o
   Prisma.InputJsonValue exige */
export type ItemHistorico = {
  role: (typeof ROLES_VALIDOS)[number];
  content: string;
};

/* O n8n não deve precisar comparar datas: o servidor decide se está pausado */
export function pausaAtiva(pausadoAte: Date | null): boolean {
  return pausadoAte !== null && pausadoAte.getTime() > Date.now();
}

/* Instante em que uma pausa de N minutos começada agora termina */
export function fimDaPausa(minutos: number, agora = Date.now()): Date {
  return new Date(agora + minutos * 60_000);
}

/*
  Poda: só os itens mais recentes, e só role/content — a linha não cresce
  sem limite nem guarda campo que chegou por engano.
*/
export function podarHistorico(itens: ItemHistorico[]): ItemHistorico[] {
  return itens.slice(-MAX_ITENS_HISTORICO).map((i) => ({ role: i.role, content: i.content }));
}

/* Lê o Json do banco como histórico, descartando item malformado */
export function lerHistorico(json: unknown): ItemHistorico[] {
  if (!Array.isArray(json)) return [];
  return json.filter(
    (i): i is ItemHistorico =>
      typeof i === "object" &&
      i !== null &&
      ROLES_VALIDOS.includes((i as ItemHistorico).role) &&
      typeof (i as ItemHistorico).content === "string"
  );
}
