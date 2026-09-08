import { prisma } from "@/lib/db";
import { STATUS_ORDEM, STATUS_ROTULO, formatarDataHora } from "@/lib/crm";
import { lerFiltros, filtrosParaQuery, prepararExportacao } from "@/lib/exportacaoResumo";
import { CAMPO, ROTULO, BOTAO_INK, BOTAO_BORDA, BOTAO_LIME, CARTAO } from "@/components/admin/estilos";

/*
  Exportar Resumo: uma linha por lead com o resumo da conversa e os sinais
  de follow-up (quem falou por último, dias sem resposta). O arquivo vai ser
  colado numa conversa com o Claude para triagem; o CSV com as etiquetas
  sugeridas volta por /admin/etiquetas.

  A página conta o que será exportado (banco + lista de chats da uazapi, sem
  IA). Se houver leads sem resumo com chat na uazapi, mostra o custo
  estimado e só gera com a caixa marcada.
*/

const ULTIMAS_EXPORTACOES = 8;

export default async function ExportarResumoPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const filtros = lerFiltros(params);
  const [prep, rastro] = await Promise.all([
    prepararExportacao(filtros),
    prisma.exportacaoLog.findMany({ orderBy: { executadoEm: "desc" }, take: ULTIMAS_EXPORTACOES }),
  ]);
  const query = filtrosParaQuery(filtros);
  const podeGerar = prep.candidatosResumo > 0 && prep.iaConfigurada && prep.uazapi === "ok";
  const custo = prep.custoEstimadoUsd.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });
  const plural = (n: number, s: string, p: string) => (n === 1 ? s : p);

  return (
    <main>
      <h1 className="text-2xl font-extrabold tracking-[-0.025em]">Exportar resumo das conversas</h1>
      <p className="mt-1 max-w-2xl text-sm text-text-2">
        Uma linha por lead: resumo gerado por IA, quem falou por último e há quantos dias. O
        arquivo contém dado pessoal — cada download fica registrado abaixo.
      </p>

      <form
        method="get"
        className={`${CARTAO} mt-6 grid gap-3 p-5 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end`}
      >
        <div>
          <label htmlFor="f-status" className={ROTULO}>
            Status
          </label>
          <select id="f-status" name="status" defaultValue={filtros.status ?? ""} className={CAMPO}>
            <option value="">Todos</option>
            {STATUS_ORDEM.map((s) => (
              <option key={s} value={s}>
                {STATUS_ROTULO[s]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="f-etiqueta" className={ROTULO}>
            Etiqueta
          </label>
          <select id="f-etiqueta" name="etiqueta" defaultValue={filtros.etiqueta ?? ""} className={CAMPO}>
            <option value="">Com ou sem</option>
            <option value="sem">Só sem etiqueta</option>
            <option value="com">Só com etiqueta</option>
          </select>
        </div>
        <div>
          <label htmlFor="f-dias" className={ROTULO}>
            Só com mais de N dias sem resposta
          </label>
          <input
            id="f-dias"
            name="dias"
            type="number"
            min={1}
            max={365}
            inputMode="numeric"
            defaultValue={filtros.dias ?? ""}
            placeholder="ex.: 3"
            className={CAMPO}
          />
        </div>
        <button type="submit" className={`${BOTAO_INK} sm:col-span-2 lg:col-auto`}>
          Contar
        </button>
      </form>

      <section className={`${CARTAO} mt-6 p-6`}>
        <h2 className="font-semibold">O que será exportado</h2>
        <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <Numero rotulo="Leads" valor={prep.total} />
          <Numero rotulo="Com conversa do assistente" valor={prep.comConversaDoAgente} />
          <Numero rotulo="Com chat só na uazapi" valor={prep.comChatUazapi} />
          <Numero rotulo="Sem conversa encontrada" valor={prep.semConversa} />
        </dl>

        {prep.uazapi === "nao_configurada" && (
          <p className="mt-4 text-sm text-text-2">
            uazapi não configurada (UAZAPI_BASE_URL e UAZAPI_TOKEN no .env): conversas atendidas à
            mão, sem histórico do assistente, saem sem dados de mensagem.
          </p>
        )}
        {prep.uazapi === "erro" && (
          <p className="mt-4 text-sm font-medium text-[#8f2c1e]">
            uazapi não respondeu ({prep.erroUazapi}). Dá para exportar mesmo assim, só com o que
            está no banco.
          </p>
        )}

        <form method="get" action="/api/admin/exportacao-resumo" className="mt-6">
          {[...query.entries()].map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}

          {prep.candidatosResumo > 0 && (
            <div className="rounded-[8px] border border-[#7a5c00]/30 bg-[#fff3c4] p-4 text-sm text-[#7a5c00]">
              <p className="font-semibold">
                {prep.candidatosResumo} {plural(prep.candidatosResumo, "lead", "leads")} sem resumo{" "}
                {plural(prep.candidatosResumo, "tem", "têm")} conversa na uazapi.
              </p>
              <p className="mt-1">
                Gerar esses resumos chama a API da Anthropic: custo estimado de{" "}
                <strong>{custo}</strong> (cerca de US$ 0,01 por conversa). Nada é chamado sem a
                caixa abaixo marcada. Conversas com menos de 4 mensagens são puladas.
              </p>
              {podeGerar ? (
                <label className="mt-3 flex items-start gap-2 font-medium">
                  <input type="checkbox" name="gerarResumos" value="1" className="mt-1 size-4" />
                  <span>
                    Sim, gerar {plural(prep.candidatosResumo, "esse resumo", "esses resumos")} agora e
                    gravar no lead (não repete na próxima exportação)
                  </span>
                </label>
              ) : (
                <p className="mt-2">
                  {!prep.iaConfigurada
                    ? "ANTHROPIC_API_KEY não está no .env — a exportação sai sem esses resumos."
                    : "Sem acesso à uazapi agora — a exportação sai sem esses resumos."}
                </p>
              )}
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-2">
            <button type="submit" name="formato" value="csv" className={BOTAO_LIME} disabled={prep.total === 0}>
              Exportar CSV
            </button>
            <button type="submit" name="formato" value="json" className={BOTAO_BORDA} disabled={prep.total === 0}>
              Exportar JSON
            </button>
          </div>
          <p className="mt-3 text-[13px] text-text-2">
            Colunas: telefone, nome, status, etiquetas, resumo, uso, ultima_mensagem_em,
            quem_falou_por_ultimo, dias_sem_resposta, total_mensagens, followups_enviados, opt_out. O
            resumo é o texto gerado por IA — nunca as mensagens. Para aplicar as etiquetas que
            voltarem, use{" "}
            <a href="/admin/etiquetas" className="underline underline-offset-2">
              Etiquetas
            </a>
            .
          </p>
        </form>
      </section>

      <section className={`${CARTAO} mt-6 p-6`}>
        <h2 className="font-semibold">Rastro das exportações</h2>
        {rastro.length === 0 ? (
          <p className="mt-3 text-sm text-text-2">Nenhuma exportação ainda.</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink/10 text-sm">
            {rastro.map((r) => (
              <li key={r.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>
                  {formatarDataHora(r.executadoEm)} · {r.formato.toUpperCase()} · {r.registros}{" "}
                  {plural(r.registros, "registro", "registros")}
                  {r.resumosGerados > 0
                    ? ` · ${r.resumosGerados} ${plural(r.resumosGerados, "resumo gerado", "resumos gerados")}`
                    : ""}
                </span>
                <span className="text-text-2">{r.ip ?? "IP desconhecido"}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function Numero({ rotulo, valor }: { rotulo: string; valor: number }) {
  return (
    <div>
      <dt className="text-[13px] font-medium text-text-2">{rotulo}</dt>
      <dd className="num-display text-2xl font-extrabold">{valor}</dd>
    </div>
  );
}
