"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ROTULO_STATUS_LINHA,
  STATUS_APLICAVEL,
  STATUS_EXIGE_CONFIRMACAO,
  type LinhaPreview,
  type StatusLinha,
} from "@/lib/etiquetas";
import { preverEtiquetasAction, aplicarEtiquetasAction } from "@/app/admin/etiquetas/actions";
import { CAMPO, BOTAO_INK, BOTAO_LIME, BOTAO_BORDA } from "@/components/admin/estilos";

/*
  Colagem → pré-visualização → aplicar. Estado só de tela (nada em
  localStorage). Telefone casa pela forma canônica (nono dígito); linha
  que casou assim só entra no "Aplicar" com a caixa da linha marcada — a
  pessoa confere antes. Duplicado não é aplicado.
*/

const COR_STATUS: Record<StatusLinha, string> = {
  ok: "bg-[#d9f2df] text-[#1d6b34]",
  etiqueta_nova: "bg-lime-400 text-ink",
  nono_digito: "bg-[#fff3c4] text-[#7a5c00]",
  etiqueta_ja_aplicada: "bg-muted text-ink border border-ink/15",
  lead_nao_encontrado: "bg-[#fbe4e0] text-[#8f2c1e]",
  telefone_ambiguo: "bg-[#fbe4e0] text-[#8f2c1e]",
  linha_invalida: "bg-[#fbe4e0] text-[#8f2c1e]",
  linha_repetida: "bg-muted text-ink border border-ink/15",
};

const EXEMPLO = "telefone,etiqueta,prioridade\n41988881253,quente,alta\n41988881253,quer test drive,alta";

export default function AplicarEtiquetas() {
  const router = useRouter();
  const [texto, setTexto] = useState("");
  const [linhas, setLinhas] = useState<LinhaPreview[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<string | null>(null);
  const [confirmados, setConfirmados] = useState<Set<number>>(new Set());
  const [pendente, startTransition] = useTransition();

  function prever() {
    setResultado(null);
    setErro(null);
    startTransition(async () => {
      const r = await preverEtiquetasAction(texto);
      setLinhas(r.linhas);
      setErro(r.erro ?? null);
      setConfirmados(new Set());
    });
  }

  function alternarConfirmado(n: number) {
    setConfirmados((atual) => {
      const novo = new Set(atual);
      if (novo.has(n)) novo.delete(n);
      else novo.add(n);
      return novo;
    });
  }

  const paraAplicar = (linhas ?? []).filter(
    (l) =>
      l.leadId &&
      STATUS_APLICAVEL.includes(l.status) &&
      (l.status !== STATUS_EXIGE_CONFIRMACAO || confirmados.has(l.n))
  );
  const aguardandoConfirmacao = (linhas ?? []).filter(
    (l) => l.status === STATUS_EXIGE_CONFIRMACAO && !confirmados.has(l.n)
  ).length;
  const duplicados = (linhas ?? []).filter((l) => l.status === "telefone_ambiguo").length;

  function aplicar() {
    startTransition(async () => {
      const r = await aplicarEtiquetasAction(
        paraAplicar.map((l) => ({ leadId: l.leadId!, etiqueta: l.etiqueta }))
      );
      setResultado(
        `${r.aplicadas} etiqueta${r.aplicadas === 1 ? "" : "s"} aplicada${r.aplicadas === 1 ? "" : "s"}` +
          (r.etiquetasCriadas ? ` · ${r.etiquetasCriadas} nova${r.etiquetasCriadas === 1 ? "" : "s"} criada${r.etiquetasCriadas === 1 ? "" : "s"}` : "") +
          (r.ignoradas ? ` · ${r.ignoradas} ignorada${r.ignoradas === 1 ? "" : "s"}` : "")
      );
      setLinhas(null);
      setTexto("");
      setConfirmados(new Set());
      router.refresh();
    });
  }

  return (
    <div className="mt-4">
      <label htmlFor="csv-etiquetas" className="sr-only">
        CSV com telefone e etiqueta
      </label>
      <textarea
        id="csv-etiquetas"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        rows={8}
        spellCheck={false}
        placeholder={EXEMPLO}
        className={`${CAMPO} font-mono text-[13px]`}
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" onClick={prever} disabled={pendente || !texto.trim()} className={BOTAO_INK}>
          {pendente && !linhas ? "Lendo..." : "Pré-visualizar"}
        </button>
        {linhas && (
          <button
            type="button"
            onClick={() => {
              setLinhas(null);
              setErro(null);
            }}
            className={BOTAO_BORDA}
          >
            Limpar
          </button>
        )}
        {resultado && <p className="text-sm font-medium text-[#1d6b34]">{resultado}</p>}
      </div>

      {erro && <p className="mt-3 text-sm font-medium text-[#8f2c1e]">{erro}</p>}

      {linhas && linhas.length > 0 && (
        <>
          <div className="mt-5 overflow-x-auto rounded-[8px] border border-ink/10">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-ink/10 text-xs font-semibold uppercase tracking-[0.14em] text-text-2">
                  <th className="px-3 py-2 font-semibold">#</th>
                  <th className="px-3 py-2 font-semibold">Telefone colado</th>
                  <th className="px-3 py-2 font-semibold">Lead encontrado</th>
                  <th className="px-3 py-2 font-semibold">Etiqueta</th>
                  <th className="px-3 py-2 font-semibold">Situação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/10">
                {linhas.map((l) => (
                  <tr key={l.n} className="align-top">
                    <td className="px-3 py-2 text-text-2">{l.n}</td>
                    <td className="px-3 py-2 font-mono text-[13px]">{l.telefone}</td>
                    <td className="px-3 py-2">
                      {l.leadId ? (
                        <>
                          <a href={`/admin/leads/${l.leadId}`} className="font-medium underline-offset-2 hover:underline">
                            {l.leadNome}
                          </a>
                          <span className="block text-[12px] text-text-2">{l.leadTelefone}</span>
                        </>
                      ) : (
                        <span className="text-text-2">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2">{l.etiqueta || <span className="text-text-2">—</span>}</td>
                    <td className="px-3 py-2">
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${COR_STATUS[l.status]}`}>
                        {ROTULO_STATUS_LINHA[l.status]}
                      </span>
                      {l.status === STATUS_EXIGE_CONFIRMACAO && (
                        <label className="mt-1.5 flex items-center gap-2 text-[13px]">
                          <input
                            type="checkbox"
                            checked={confirmados.has(l.n)}
                            onChange={() => alternarConfirmado(l.n)}
                            className="size-4"
                          />
                          É a mesma pessoa — pode aplicar
                        </label>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" onClick={aplicar} disabled={pendente || paraAplicar.length === 0} className={BOTAO_LIME}>
              {pendente ? "Aplicando..." : `Aplicar ${paraAplicar.length} linha${paraAplicar.length === 1 ? "" : "s"}`}
            </button>
            <p className="text-[13px] text-text-2">
              {linhas.length} linha{linhas.length === 1 ? "" : "s"} lida{linhas.length === 1 ? "" : "s"}.
              {aguardandoConfirmacao > 0 &&
                ` ${aguardandoConfirmacao} que casaram pelo nono dígito ficam de fora até você marcar a caixa.`}
              {duplicados > 0 &&
                ` ${duplicados} com lead duplicado (mesmo número em mais de um cadastro) ficam de fora — resolva na lista.`}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
