/*
  Normalização de telefone BR — fonte única, em .mjs de propósito: é usada
  tanto pelo código TypeScript do site (via reexport em lib/crm.ts) quanto
  pelos scripts em scripts/*.mjs, que rodam com `node` puro e não importam
  TypeScript. Os tipos vêm do JSDoc (allowJs no tsconfig).
*/

/**
 * Chave de comparação: só dígitos, sem o +55 (10 ou 11 dígitos nacionais).
 * @param {string} valor
 * @returns {string}
 */
export function telefoneChave(valor) {
  const digitos = valor.replace(/\D/g, "");
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith("55")) {
    return digitos.slice(2);
  }
  return digitos;
}

/**
 * Forma canônica para COMPARAR números vindos de fontes diferentes.
 *
 * O JID do WhatsApp (o que a uazapi e o n8n entregam) omite o nono dígito
 * dos celulares de DDD >= 31 e mantém para DDD 11–30 — por isso leads de
 * 41/42 chegam com 10 dígitos e os de 11/15 com 11. Não é dado perdido: é
 * a forma como o WhatsApp identifica o número. Regra (08/09/2026):
 *
 * - 10 dígitos, DDD >= 31 e assinante começando em 6–9 → celular: o
 *   canônico tem o 9 inserido depois do DDD (4188881253 → 41988881253).
 * - 10 dígitos com assinante 2–5 → fixo, fica como está.
 * - 11 dígitos (ou DDD 11–30) → fica como está.
 *
 * Só para comparar: o valor gravado no banco não muda por aqui.
 * @param {string} valor
 * @returns {string}
 */
export function telefoneCanonico(valor) {
  const chave = telefoneChave(valor);
  if (chave.length === 10) {
    const ddd = Number(chave.slice(0, 2));
    if (ddd >= 31 && /[6-9]/.test(chave[2])) {
      return `${chave.slice(0, 2)}9${chave.slice(2)}`;
    }
  }
  return chave;
}

/**
 * Máscara BR de telefone: (41) 98888-1253
 * @param {string} valor
 * @returns {string}
 */
export function formatarTelefone(valor) {
  const digitos = valor.replace(/\D/g, "").slice(0, 11);
  if (digitos.length <= 2) return digitos;
  if (digitos.length <= 7) return `(${digitos.slice(0, 2)}) ${digitos.slice(2)}`;
  return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 7)}-${digitos.slice(7)}`;
}
