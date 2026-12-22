import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { jsonDownload } from "@/server/json-download";
import { RateLimitError } from "@/server/rate-limit";
import { loadOrgExport } from "@/server/workspace/org-export";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ orgId: string }> },
): Promise<Response> {
  const { orgId } = await params;
  try {
    const { slug, payload } = await loadOrgExport(orgId);
    const day = new Date().toISOString().slice(0, 10);
    return jsonDownload(payload, `complyloop-${slug}-${day}.json`);
  } catch (error) {
    if (!(error instanceof PublicError)) throw error;
    const status = error instanceof RateLimitError ? 429 : 403;
    return new Response(error.message, { status });
  }
}
