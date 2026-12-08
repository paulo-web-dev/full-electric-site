/*
  Rate limit por IP com janela deslizante, em memória do processo.
  O site roda em um único container, então o mapa é global de fato. Se um dia
  houver mais de uma réplica, cada uma terá seu próprio teto — trocar por Redis
  nesse caso.
*/

/* Formulário público: teto por IP de visitante. */
export const LIMITE_LEADS_POR_IP = 5;
export const JANELA_LEADS_MS = 60 * 60 * 1000;

/* Escrita em /api/agent/* (POST de leads, followups e conversas, balde
   único): teto por token, não por IP — o agente sai de um IP só. É o único
   balde da automação; as telas do admin não passam por rate limit (sessão).
   600/h: cada mensagem de cliente custa 2–3 gravações (conversa, lead, nota),
   então cobre 200–300 mensagens/h. O teto segura laço descontrolado, não o
   atendimento: com 60/h o agente bateu no limite em produção (08/12/2026) e
   a resposta pronta não chegou ao cliente. Token vazado: pior caso ~14.400
   gravações/dia, todas com a mesma origem. GET não tem limite.
   Ajuste sem rebuild: AGENTE_LIMITE_POR_HORA no .env + restart do container.
   Raciocínio completo em docs/INTEGRACAO-WHATSAPP.md. */
export const LIMITE_AGENTE_PADRAO = 600;
export const JANELA_EXTERNO_MS = 60 * 60 * 1000;
/* Fração do teto a partir da qual o servidor loga aviso */
export const AVISO_AGENTE_FRACAO = 0.8;

export function limiteAgentePorHora(): number {
  const bruto = process.env.AGENTE_LIMITE_POR_HORA;
  if (!bruto) return LIMITE_AGENTE_PADRAO;
  const n = Number.parseInt(bruto, 10);
  if (!Number.isInteger(n) || n < 1 || String(n) !== bruto.trim()) {
    console.error(
      `AGENTE_LIMITE_POR_HORA inválido ("${bruto}") — usando ${LIMITE_AGENTE_PADRAO}`
    );
    return LIMITE_AGENTE_PADRAO;
  }
  return n;
}

const janelas = new Map<string, number[]>();

export type Consumo = {
  permitido: boolean;
  /** gravações na janela, contando esta se foi permitida */
  usados: number;
  /** segundos até liberar uma vaga (só faz sentido quando recusado) */
  retryAfterS: number;
};

export function consumir(
  chave: string,
  limite: number,
  janelaMs: number
): Consumo {
  const agora = Date.now();
  const recentes = (janelas.get(chave) ?? []).filter(
    (t) => agora - t < janelaMs
  );

  if (recentes.length >= limite) {
    janelas.set(chave, recentes);
    // A vaga abre quando a gravação mais antiga da janela expira
    const retryAfterS = Math.max(
      1,
      Math.ceil((recentes[0] + janelaMs - agora) / 1000)
    );
    return { permitido: false, usados: recentes.length, retryAfterS };
  }

  recentes.push(agora);
  janelas.set(chave, recentes);

  // Limpeza para o mapa não crescer sem limite
  if (janelas.size > 5000) {
    for (const [k, tempos] of janelas) {
      if (tempos.every((t) => agora - t >= janelaMs)) janelas.delete(k);
    }
  }
  return { permitido: true, usados: recentes.length, retryAfterS: 0 };
}

export function permitido(
  chave: string,
  limite: number,
  janelaMs: number
): boolean {
  return consumir(chave, limite, janelaMs).permitido;
}

/*
  IP do cliente a partir de X-Forwarded-For.

  Cada proxy confiável acrescenta ao FIM da lista o IP de quem falou com ele;
  tudo o que vem antes foi enviado pelo cliente e pode ser forjado. Com N
  proxies confiáveis na frente (TRUST_PROXY_HOPS=N), o IP real é o N-ésimo a
  contar do fim.

  Em produção o site está atrás do Traefik da VPS, e só dele: N=1. Detalhe
  que confunde: o Traefik NÃO acrescenta o próprio IP à lista — ele acrescenta
  o IP de quem falou com ele, que é o visitante. Na configuração padrão
  (forwardedHeaders sem trustedIPs) ele ainda descarta qualquer X-Forwarded-For
  vindo de fora e entrega a lista com um único item, o IP real. Nos dois casos
  o último item é o visitante, e N=1 lê exatamente esse. Só vira 2 se entrar
  outro proxy na frente do Traefik (ex.: Cloudflare) E o Traefik for
  configurado para confiar nele (docs/DEPLOY.md, seção "IP real").

  Sem a variável (ou com valor inválido / menor que 1) mantém o comportamento
  original: o primeiro IP da lista. Atrás de proxy isso é perigoso — todo mundo
  pode cair na mesma chave e o limite bloqueia o site inteiro.
*/
export function ipDoCliente(headers: Headers): string {
  const lista = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((parte) => parte.trim())
    .filter(Boolean);
  if (lista.length === 0) return "desconhecido";

  const hops = Number.parseInt(process.env.TRUST_PROXY_HOPS ?? "", 10);
  if (!Number.isInteger(hops) || hops < 1) return lista[0];

  return lista[Math.max(0, lista.length - hops)];
}
