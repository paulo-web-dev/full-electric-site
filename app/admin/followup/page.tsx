import { prisma } from "@/lib/db";
import { STATUS_ORDEM, STATUS_ROTULO, formatarDataHora } from "@/lib/crm";
import { lerFiltrosFollowup, listarElegiveis, estadoRitmo, PAUSA_AGENTE_MINUTOS } from "@/lib/followupManual";
import { LIMITE_POR_HORA, LIMITE_POR_DIA, HORA_INICIO, HORA_FIM } from "@/lib/followupRegras";
import { precosVigentes } from "@/lib/precos";
import { uazapiConfigurada } from "@/lib/uazapi";
import FilaFollowup from "@/components/admin/FilaFollowup";
import { CAMPO, ROTULO, BOTAO_INK, CARTAO } from "@/components/admin/estilos";

/*
  Follow-up assistido: um card por lead elegível (regras em
  lib/followupManual.ts), resumo inteiro à vista, sugestão da IA editável e
  envio pela uazapi um clique por lead. No rodapé, os últimos envios, para
  não repetir mensagem.
*/

const HISTORICO = 30;

export default async function FollowupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const filtros = lerFiltrosFollowup(params);
  const [cards, ritmo, etiquetas, historico, precos] = await Promise.all([
    listarElegiveis(filtros),
    estadoRitmo(),
    prisma.etiqueta.findMany({ select: { id: true, nome: true }, orderBy: { nome: "asc" } }),
    prisma.followupEnviado.findMany({
      orderBy: { enviadoEm: "desc" },
      take: HISTORICO,
      include: { lead: { select: { nome: true } } },
    }),
    precosVigentes(),
  ]);

  return (
    <main>
      <h1 className="text-2xl font-extrabold tracking-[-0.025em]">Follow-up</h1>
      <p className="mt-1 max-w-2xl text-sm text-text-2">
        Um lead por vez: leia o resumo, gere ou escreva a mensagem, edite e envie. Máximo de{" "}
        {LIMITE_POR_HORA} envios por hora e {LIMITE_POR_DIA} por dia, das {HORA_INICIO}h às {HORA_FIM}h,
        de segunda a sábado. Ao enviar, o assistente fica pausado por {PAUSA_AGENTE_MINUTOS / 60} horas
        nesse número: se a pessoa responder, quem atende é você.
      </p>

      <form method="get" className={`${CARTAO} mt-6 grid gap-3 p-5 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end`}>
        <div>
          <label htmlFor="f-status" className={ROTULO}>
            Status
          </label>
          <select id="f-status" name="status" defaultValue={filtros.status ?? ""} className={CAMPO}>
            <option value="">Todos em aberto</option>
            {STATUS_ORDEM.filter((s) => s !== "VENDIDO" && s !== "PERDIDO").map((s) => (
              <option key={s} value={s}>
                {STATUS_ROTULO[s]}
              </option>
            ))}
          </select>
        </div>
        {etiquetas.length > 0 && (
          <div>
            <label htmlFor="f-etiqueta" className={ROTULO}>
              Etiqueta
            </label>
            <select id="f-etiqueta" name="etiqueta" defaultValue={filtros.etiqueta ?? ""} className={CAMPO}>
              <option value="">Todas</option>
              {etiquetas.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.nome}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <label htmlFor="f-dias" className={ROTULO}>
            Parado há pelo menos N dias
          </label>
          <input
            id="f-dias"
            name="dias"
            type="number"
            min={3}
            max={365}
            inputMode="numeric"
            defaultValue={filtros.dias ?? ""}
            placeholder="2 (padrão)"
            className={CAMPO}
          />
        </div>
        <button type="submit" className={`${BOTAO_INK} sm:col-span-2 lg:col-auto`}>
          Filtrar
        </button>
      </form>

      <FilaFollowup
        cards={cards}
        ritmoInicial={ritmo}
        iaConfigurada={Boolean(process.env.ANTHROPIC_API_KEY)}
        uazapiConfigurada={uazapiConfigurada()}
        precos={precos}
      />

      <section className={`${CARTAO} mt-10 p-6`}>
        <h2 className="font-semibold">Últimos {HISTORICO} follow-ups enviados</h2>
        {historico.length === 0 ? (
          <p className="mt-3 text-sm text-text-2">Nenhum follow-up manual enviado ainda.</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink/10 text-sm">
            {historico.map((h) => (
              <li key={h.id} className="py-3">
                <p className="flex flex-wrap gap-x-2 text-[13px] text-text-2">
                  <span>{formatarDataHora(h.enviadoEm)}</span>
                  <span>·</span>
                  <a href={`/admin/leads/${h.leadId}`} className="underline underline-offset-2">
                    {h.lead.nome}
                  </a>
                  <span>· {h.telefone}</span>
                  <span>· {h.sugestao === null ? "escrita à mão" : h.editado ? "editada" : "sugestão sem edição"}</span>
                </p>
                <p className="mt-1 whitespace-pre-line">{h.mensagem}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
