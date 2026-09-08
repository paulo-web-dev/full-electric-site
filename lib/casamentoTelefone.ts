import { telefoneChave, telefoneCanonico } from "@/lib/crm";

/*
  Casamento de registros por telefone entre fontes diferentes — usado pela
  exportação do resumo (ConversaAgente e chats da uazapi ↔ Lead) e pela
  aplicação de etiquetas (CSV colado ↔ Lead).

  O JID do WhatsApp omite o nono dígito dos celulares de DDD >= 31, então o
  mesmo número aparece com 10 dígitos (vindo do WhatsApp) e com 11 (vindo do
  formulário do site ou digitado). A comparação é sempre pela forma
  canônica dos dois lados (telefoneCanonico em lib/telefone.mjs):

  - "exato": as chaves brutas são iguais;
  - "canonico": as brutas diferem, mas a canônica é a mesma (um lado sem o
    nono dígito) — determinístico, não é palpite;
  - "ambiguo": mais de um registro com a mesma canônica (lead duplicado:
    cadastrado pelo site com 11 e pelo WhatsApp com 10) — quem chama decide;
  - "nenhum".
*/

export interface IndiceTelefones<T> {
  porCanonico: Map<string, { item: T; chave: string }[]>;
}

export function montarIndice<T>(itens: T[], telefoneDe: (item: T) => string): IndiceTelefones<T> {
  const porCanonico = new Map<string, { item: T; chave: string }[]>();
  for (const item of itens) {
    const chave = telefoneChave(telefoneDe(item));
    if (chave.length < 10) continue;
    const canonico = telefoneCanonico(chave);
    porCanonico.set(canonico, [...(porCanonico.get(canonico) ?? []), { item, chave }]);
  }
  return { porCanonico };
}

export type Casamento<T> =
  | { tipo: "exato"; item: T }
  | { tipo: "canonico"; item: T }
  | { tipo: "ambiguo"; candidatos: T[] }
  | { tipo: "nenhum" };

export function casar<T>(indice: IndiceTelefones<T>, telefone: string): Casamento<T> {
  const chave = telefoneChave(telefone);
  if (chave.length < 10) return { tipo: "nenhum" };
  const candidatos = indice.porCanonico.get(telefoneCanonico(chave)) ?? [];
  if (candidatos.length === 0) return { tipo: "nenhum" };
  if (candidatos.length > 1) return { tipo: "ambiguo", candidatos: candidatos.map((c) => c.item) };
  const [unico] = candidatos;
  return { tipo: unico.chave === chave ? "exato" : "canonico", item: unico.item };
}
