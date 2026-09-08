import { prisma } from "@/lib/db";
import { ipDoCliente } from "@/lib/rateLimit";
import { hojeEmSaoPaulo } from "@/lib/crm";
import { lerFiltros, gerarLinhas, linhasParaCsv } from "@/lib/exportacaoResumo";

/*
  Download do resumo de conversas (CSV ou JSON, mesmos dados). Protegida
  pelo middleware (sessão do admin). Cada download grava um ExportacaoLog:
  dado pessoal saiu do sistema num arquivo — precisa deixar rastro.

  `gerarResumos=1` só chega aqui pela caixa de confirmação da tela
  /admin/exportar-resumo, depois do custo estimado — sem ela, nenhuma
  chamada paga é feita.
*/

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const formato = params.get("formato") === "json" ? "json" : "csv";
  const gerarResumos = params.get("gerarResumos") === "1";
  const filtros = lerFiltros(Object.fromEntries(params));

  if (gerarResumos && !process.env.ANTHROPIC_API_KEY) {
    return new Response(
      "ANTHROPIC_API_KEY ausente: não dá para gerar resumos novos. Exporte sem essa opção.",
      { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } }
    );
  }

  const { linhas, resumosGerados, avisos } = await gerarLinhas(filtros, { gerarResumos });

  await prisma.exportacaoLog.create({
    data: {
      formato,
      registros: linhas.length,
      filtros: JSON.stringify({ ...filtros, gerarResumos }),
      resumosGerados,
      ip: ipDoCliente(request.headers),
      userAgent: request.headers.get("user-agent")?.slice(0, 300) ?? null,
    },
  });
  if (avisos.length) console.warn("exportacao-resumo:", avisos.join(" | "));

  const nome = `resumo-conversas-${hojeEmSaoPaulo()}.${formato}`;
  const corpo = formato === "json" ? JSON.stringify(linhas, null, 2) : linhasParaCsv(linhas);
  return new Response(corpo, {
    headers: {
      "Content-Type":
        formato === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nome}"`,
      "Cache-Control": "no-store",
      "X-Resumos-Gerados": String(resumosGerados),
      "X-Avisos": String(avisos.length),
    },
  });
}
