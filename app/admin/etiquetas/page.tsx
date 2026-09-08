import { resumoPorEtiqueta, DIAS_PARADO, MAX_LINHAS_LOTE } from "@/lib/etiquetas";
import AplicarEtiquetas from "@/components/admin/AplicarEtiquetas";
import { CARTAO } from "@/components/admin/estilos";

/*
  Resumo de Etiquetas: (A) visão por etiqueta, com quantos leads e quantos
  parados há mais de 7 dias — clicar filtra a lista de leads; (B) aplicação
  em lote a partir do CSV que volta da triagem (telefone,etiqueta), com
  pré-visualização obrigatória antes de gravar.
*/

export default async function EtiquetasPage() {
  const etiquetas = await resumoPorEtiqueta();
  const totalLeadsEtiquetados = etiquetas.reduce((s, e) => s + e.total, 0);

  return (
    <main>
      <h1 className="text-2xl font-extrabold tracking-[-0.025em]">Etiquetas</h1>
      <p className="mt-1 max-w-2xl text-sm text-text-2">
        Etiquetas de triagem dos leads. Clique em uma para ver os leads; cole abaixo o CSV
        para aplicar várias de uma vez.
      </p>

      <section className={`${CARTAO} mt-6 p-6`}>
        <h2 className="font-semibold">Por etiqueta</h2>
        {etiquetas.length === 0 ? (
          <p className="mt-3 text-sm text-text-2">
            Nenhuma etiqueta ainda. Elas nascem na primeira aplicação em lote (abaixo): toda
            etiqueta que não existir é criada na hora, com a cor padrão.
          </p>
        ) : (
          <>
            <p className="mt-1 text-[13px] text-text-2">
              {etiquetas.length} etiqueta{etiquetas.length === 1 ? "" : "s"} ·{" "}
              {totalLeadsEtiquetados} aplicaç{totalLeadsEtiquetados === 1 ? "ão" : "ões"}. Parado =
              em aberto e sem atualização nem nota há mais de {DIAS_PARADO} dias.
            </p>
            <ul className="mt-4 divide-y divide-ink/10">
              {etiquetas.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <a
                    href={`/admin/leads?etiqueta=${encodeURIComponent(e.id)}`}
                    className="inline-flex items-center gap-2 font-medium underline-offset-2 hover:underline"
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block size-3 rounded-full"
                      style={{ backgroundColor: e.cor }}
                    />
                    {e.nome}
                  </a>
                  <span className="text-sm text-text-2">
                    <span className="num-display font-semibold text-ink">{e.total}</span>{" "}
                    lead{e.total === 1 ? "" : "s"}
                    {e.parados > 0 && (
                      <>
                        {" · "}
                        <span className="num-display font-semibold text-[#8f2c1e]">{e.parados}</span>{" "}
                        parado{e.parados === 1 ? "" : "s"} há mais de {DIAS_PARADO} dias
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className={`${CARTAO} mt-6 p-6`}>
        <h2 className="font-semibold">Aplicar etiquetas em lote</h2>
        <p className="mt-1 text-sm text-text-2">
          Cole um CSV com, no mínimo, as colunas <code>telefone,etiqueta</code> — colunas extras
          (prioridade, motivo…) são ignoradas. Uma linha por par; o mesmo telefone pode aparecer
          várias vezes. Máximo de {MAX_LINHAS_LOTE} linhas. Nada é gravado antes de você conferir a
          pré-visualização e clicar em Aplicar.
        </p>
        <AplicarEtiquetas />
      </section>
    </main>
  );
}
