"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { CardFollowup } from "@/lib/followupManual";
import type { PrecoVigente } from "@/lib/precos";
import {
  AVISO_RAPIDO_MS,
  LIMITE_POR_DIA,
  LIMITE_POR_HORA,
  MAX_CARACTERES,
  SUGESTOES_EM_LOTE,
  avisosDaMensagem,
  type EstadoRitmo,
} from "@/lib/followupRegras";
import { STATUS_COR, STATUS_ROTULO } from "@/lib/crm";
import { gerarSugestaoAction, enviarFollowupAction, estadoRitmoAction } from "@/app/admin/followup/actions";
import { CAMPO, BOTAO_INK, BOTAO_LIME, BOTAO_BORDA, CARTAO } from "@/components/admin/estilos";

/*
  Fila do follow-up manual. Estado só de tela (nada em localStorage):
  "Pular" some com o card até recarregar a página. O envio é sempre um
  clique por lead, um de cada vez — não há botão de enviar tudo. As travas
  de ritmo valem no servidor; aqui só desabilitam o botão e avisam.
*/

interface Enviado {
  leadId: string;
  nome: string;
  enviadoEm: string;
}

const RITMO_ATUALIZA_MS = 60_000;
const RELOGIO_MS = 5_000;

export default function FilaFollowup({
  cards,
  ritmoInicial,
  iaConfigurada,
  uazapiConfigurada,
  precos,
}: {
  cards: CardFollowup[];
  ritmoInicial: EstadoRitmo;
  iaConfigurada: boolean;
  uazapiConfigurada: boolean;
  precos: PrecoVigente[];
}) {
  const router = useRouter();
  const [textos, setTextos] = useState<Record<string, string>>({});
  const [sugestoes, setSugestoes] = useState<Record<string, string>>({});
  const [erros, setErros] = useState<Record<string, string>>({});
  const [gerando, setGerando] = useState<Set<string>>(new Set());
  const [enviando, setEnviando] = useState<string | null>(null);
  const [fora, setFora] = useState<Set<string>>(new Set()); // pulados e recusados
  /* Saiu pelo WhatsApp mas não gravou: o card fica com o erro, sem Enviar */
  const [travados, setTravados] = useState<Set<string>>(new Set());
  const [pulados, setPulados] = useState(0);
  const [enviados, setEnviados] = useState<Enviado[]>([]);
  const [ritmo, setRitmo] = useState<EstadoRitmo>(ritmoInicial);
  const [avisoRapido, setAvisoRapido] = useState<string | null>(null);
  const [lote, setLote] = useState<string | null>(null);
  const [agora, setAgora] = useState(() => Date.now());
  /* Atualiza com os preços usados na última geração (a planilha pode mudar) */
  const [precosPermitidos, setPrecosPermitidos] = useState<number[]>(() => precos.map((p) => p.centavos));

  useEffect(() => {
    const relogio = setInterval(() => setAgora(Date.now()), RELOGIO_MS);
    const atualiza = setInterval(() => {
      estadoRitmoAction().then(setRitmo).catch(() => undefined);
    }, RITMO_ATUALIZA_MS);
    return () => {
      clearInterval(relogio);
      clearInterval(atualiza);
    };
  }, []);

  const enviadosIds = new Set(enviados.map((e) => e.leadId));
  const visiveis = cards.filter((c) => !fora.has(c.leadId) && !enviadosIds.has(c.leadId));

  const msDesdeUltimo = ritmo.ultimoEnvioEm ? agora - new Date(ritmo.ultimoEnvioEm).getTime() : null;
  const indoRapido = msDesdeUltimo !== null && msDesdeUltimo < AVISO_RAPIDO_MS;

  function marcar(set: (fn: (s: Set<string>) => Set<string>) => void, id: string, ligado: boolean) {
    set((atual) => {
      const novo = new Set(atual);
      if (ligado) novo.add(id);
      else novo.delete(id);
      return novo;
    });
  }

  async function gerar(card: CardFollowup) {
    marcar(setGerando, card.leadId, true);
    setErros((e) => ({ ...e, [card.leadId]: "" }));
    try {
      const r = await gerarSugestaoAction(card.leadId);
      if (r.ok) {
        setTextos((t) => ({ ...t, [card.leadId]: r.texto }));
        setSugestoes((s) => ({ ...s, [card.leadId]: r.texto }));
        setPrecosPermitidos(r.precosPermitidos);
      } else {
        setErros((e) => ({ ...e, [card.leadId]: r.erro }));
      }
    } catch {
      setErros((e) => ({ ...e, [card.leadId]: "Falha ao gerar. Tente de novo." }));
    } finally {
      marcar(setGerando, card.leadId, false);
    }
  }

  async function gerarLote() {
    const alvo = visiveis.filter((c) => c.resumo && !textos[c.leadId]?.trim()).slice(0, SUGESTOES_EM_LOTE);
    for (let i = 0; i < alvo.length; i++) {
      setLote(`Gerando ${i + 1} de ${alvo.length}…`);
      await gerar(alvo[i]);
    }
    setLote(alvo.length ? null : "Os 10 primeiros já têm texto ou não têm resumo.");
  }

  async function enviar(card: CardFollowup) {
    const mensagem = textos[card.leadId] ?? "";
    setEnviando(card.leadId);
    setErros((e) => ({ ...e, [card.leadId]: "" }));
    try {
      const r = await enviarFollowupAction(card.leadId, mensagem, sugestoes[card.leadId] ?? null);
      if (r.ok) {
        setEnviados((lista) => [{ leadId: card.leadId, nome: card.nome, enviadoEm: r.enviadoEm }, ...lista]);
        setRitmo(r.ritmo);
        setAvisoRapido(
          r.segundosDesdeAnterior !== null && r.segundosDesdeAnterior * 1000 < AVISO_RAPIDO_MS
            ? `Você enviou dois follow-ups com ${r.segundosDesdeAnterior} s de diferença. Vá com calma: o número já tomou ban.`
            : null
        );
        router.refresh();
      } else {
        setErros((e) => ({ ...e, [card.leadId]: r.erro }));
        if (r.ritmo) setRitmo(r.ritmo);
        if (r.enviadaSemRegistro) {
          marcar(setTravados, card.leadId, true);
        } else if (r.remover) {
          // Deixa o erro visível um instante antes de tirar o card
          setTimeout(() => marcar(setFora, card.leadId, true), 6000);
        }
      }
    } catch {
      setErros((e) => ({ ...e, [card.leadId]: "Falha de conexão com o servidor. Confira no WhatsApp se saiu antes de tentar de novo." }));
    } finally {
      setEnviando(null);
    }
  }

  function pular(card: CardFollowup) {
    marcar(setFora, card.leadId, true);
    setPulados((n) => n + 1);
  }

  return (
    <div>
      <div className={`${CARTAO} sticky top-0 z-10 mt-6 flex flex-wrap items-center justify-between gap-3 p-4`}>
        <p className="text-sm">
          <span className="num-display text-xl font-extrabold">{visiveis.length}</span>{" "}
          {visiveis.length === 1 ? "lead na fila" : "leads na fila"}
          {pulados > 0 && <span className="text-text-2"> · {pulados} pulado(s)</span>}
          <span className="text-text-2">
            {" "}
            · {ritmo.enviadosNaHora}/{LIMITE_POR_HORA} na hora · {ritmo.enviadosHoje}/{LIMITE_POR_DIA} hoje
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {lote && <span className="text-sm text-text-2">{lote}</span>}
          <button
            type="button"
            onClick={gerarLote}
            disabled={!iaConfigurada || lote?.startsWith("Gerando") || visiveis.length === 0}
            className={`${BOTAO_BORDA} disabled:opacity-50`}
          >
            Gerar sugestões dos 10 primeiros
          </button>
        </div>
      </div>

      {ritmo.bloqueio && (
        <p className="mt-3 rounded-[8px] border border-[#8f2c1e]/30 bg-[#fbe4e0] p-3 text-sm font-medium text-[#8f2c1e]">
          {ritmo.bloqueio}
        </p>
      )}
      {!uazapiConfigurada && (
        <p className="mt-3 rounded-[8px] border border-[#8f2c1e]/30 bg-[#fbe4e0] p-3 text-sm font-medium text-[#8f2c1e]">
          uazapi não configurada (UAZAPI_BASE_URL e UAZAPI_TOKEN no .env): dá para gerar, não para enviar.
        </p>
      )}
      <p className="mt-3 text-[13px] text-text-2">
        {precos.length > 0
          ? `Preços da planilha que a sugestão pode citar: ${precos.map((p) => `${p.rotulo}, ${p.texto}`).join(" · ")}.`
          : "Planilha de preços indisponível agora: a sugestão não cita valor."}
      </p>
      {!iaConfigurada && (
        <p className="mt-3 text-sm text-text-2">ANTHROPIC_API_KEY não está no .env: escreva a mensagem à mão.</p>
      )}
      {(avisoRapido || indoRapido) && (
        <p role="status" className="mt-3 rounded-[8px] border border-[#7a5c00]/30 bg-[#fff3c4] p-3 text-sm text-[#7a5c00]">
          {avisoRapido ??
            `Último envio há ${Math.round((msDesdeUltimo ?? 0) / 1000)} s. Você está indo rápido: o número já tomou ban.`}
        </p>
      )}

      {enviados.length > 0 && (
        <ul className="mt-4 space-y-2" aria-live="polite">
          {enviados.map((e) => (
            <li
              key={e.leadId}
              className="rounded-[8px] border border-[#1d6b34]/30 bg-[#d9f2df] px-4 py-2.5 text-sm font-medium text-[#1d6b34]"
            >
              Enviado para {e.nome} às{" "}
              {new Date(e.enviadoEm).toLocaleTimeString("pt-BR", {
                timeZone: "America/Sao_Paulo",
                hour: "2-digit",
                minute: "2-digit",
              })}{" "}
              · assistente pausado por 2 h nesse número
            </li>
          ))}
        </ul>
      )}

      {visiveis.length === 0 ? (
        <p className={`${CARTAO} mt-4 p-6 text-sm text-text-2`}>
          Nenhum lead na fila agora. Entra quem tem conversa com o assistente (4+ mensagens), está parado
          há 2 dias ou mais, recebeu menos de 3 follow-ups, não pediu para parar e não recebeu follow-up
          manual nas últimas 48 h.
        </p>
      ) : (
        <ul className="mt-4 space-y-4">
          {visiveis.map((card) => {
            const texto = textos[card.leadId] ?? "";
            const avisos = texto.trim() ? avisosDaMensagem(texto, { precosPermitidos }) : [];
            const editado = sugestoes[card.leadId] !== undefined && sugestoes[card.leadId] !== texto;
            const estaGerando = gerando.has(card.leadId);
            const idTexto = `msg-${card.leadId}`;
            return (
              <li key={card.leadId} className={`${CARTAO} p-5`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-semibold">{card.nome}</h2>
                    <p className="mt-0.5 text-sm text-text-2">
                      {card.telefone} · parado há {card.diasParado} {card.diasParado === 1 ? "dia" : "dias"} ·{" "}
                      {card.totalMensagens} mensagens · {card.followupsEnviados}/3 follow-ups
                    </p>
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_COR[card.status]}`}>
                    {STATUS_ROTULO[card.status]}
                  </span>
                </div>

                {card.etiquetas.length > 0 && (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {card.etiquetas.map((e) => (
                      <li
                        key={e.nome}
                        className="inline-flex items-center gap-1.5 rounded-full border border-ink/15 px-2.5 py-0.5 text-xs"
                      >
                        <span aria-hidden="true" className="inline-block size-2.5 rounded-full" style={{ backgroundColor: e.cor }} />
                        {e.nome}
                      </li>
                    ))}
                  </ul>
                )}

                {(card.ultimaFalaDoCliente || card.casouPeloNonoDigito || card.duplicadoDe) && (
                  <ul className="mt-3 space-y-1 text-[13px] text-[#7a5c00]">
                    {card.ultimaFalaDoCliente && (
                      <li>A última mensagem da conversa foi da pessoa: ela pode estar esperando resposta, não retomada.</li>
                    )}
                    {card.casouPeloNonoDigito && (
                      <li>Conversa encontrada pelo telefone sem o nono dígito. Confira se é a mesma pessoa.</li>
                    )}
                    {card.duplicadoDe && <li>Mesmo WhatsApp de outro lead da lista ({card.duplicadoDe}).</li>}
                  </ul>
                )}

                <div className="mt-3 rounded-[8px] bg-muted p-3 text-sm">
                  <p className="text-[13px] font-medium text-text-2">Resumo da conversa</p>
                  <p className="mt-1 whitespace-pre-line">
                    {card.resumo ?? "Sem resumo. Gere em Exportar resumo antes de pedir sugestão, ou escreva à mão."}
                  </p>
                  {card.uso && <p className="mt-1 text-text-2">Uso: {card.uso}</p>}
                </div>

                <p className="mt-3 flex flex-wrap gap-4 text-sm">
                  <a href={`/admin/leads/${card.leadId}`} className="font-medium underline underline-offset-2">
                    Ficha do lead
                  </a>
                  {card.telefoneE164 && (
                    <a
                      href={`https://wa.me/${card.telefoneE164}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium underline underline-offset-2"
                    >
                      Abrir conversa no WhatsApp
                    </a>
                  )}
                </p>

                <div className="mt-4">
                  <div className="mb-1 flex items-end justify-between gap-2">
                    <label htmlFor={idTexto} className="text-[13px] font-medium">
                      Mensagem {editado && <span className="text-text-2">(editada)</span>}
                    </label>
                    <span
                      className={`text-xs tabular-nums ${texto.length > MAX_CARACTERES ? "font-semibold text-[#8f2c1e]" : "text-text-2"}`}
                    >
                      {texto.length}/{MAX_CARACTERES}
                    </span>
                  </div>
                  <textarea
                    id={idTexto}
                    rows={4}
                    value={texto}
                    onChange={(ev) => setTextos((t) => ({ ...t, [card.leadId]: ev.target.value }))}
                    placeholder={estaGerando ? "Gerando…" : "Gere uma sugestão ou escreva a mensagem."}
                    className={CAMPO}
                  />
                  {avisos.length > 0 && (
                    <ul className="mt-2 space-y-1 text-[13px] font-medium text-[#8f2c1e]">
                      {avisos.map((a) => (
                        <li key={a}>{a}</li>
                      ))}
                    </ul>
                  )}
                  {erros[card.leadId] && (
                    <p role="alert" className="mt-2 text-sm font-medium text-[#8f2c1e]">
                      {erros[card.leadId]}
                    </p>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => gerar(card)}
                    disabled={!iaConfigurada || !card.resumo || estaGerando}
                    className={`${BOTAO_BORDA} disabled:opacity-50`}
                  >
                    {estaGerando ? "Gerando…" : texto.trim() ? "Gerar outra" : "Gerar sugestão"}
                  </button>
                  <button
                    type="button"
                    onClick={() => enviar(card)}
                    disabled={
                      !uazapiConfigurada ||
                      travados.has(card.leadId) ||
                      Boolean(ritmo.bloqueio) ||
                      enviando !== null ||
                      !texto.trim() ||
                      texto.length > MAX_CARACTERES
                    }
                    className={`${BOTAO_LIME} disabled:opacity-50`}
                  >
                    {enviando === card.leadId ? "Enviando…" : "Enviar"}
                  </button>
                  <button type="button" onClick={() => pular(card)} className={BOTAO_INK}>
                    Pular
                  </button>
                  {ritmo.bloqueio && <span className="text-[13px] text-text-2">{ritmo.bloqueio}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
