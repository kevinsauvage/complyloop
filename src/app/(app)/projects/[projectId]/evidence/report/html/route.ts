import { loadReportInput } from "@/server/reporting/report";
import { buildReportHtml } from "@/server/reporting/report-html/report";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await params;
  const context = await loadReportInput(request, projectId);
  if (!context.ok) return context.response;

  // The HTML report is the audit artifact; the Markdown route is the engineering handoff.
  const nonce = request.headers.get("x-nonce") ?? undefined;
  const html = await buildReportHtml(context.input, nonce);

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}
