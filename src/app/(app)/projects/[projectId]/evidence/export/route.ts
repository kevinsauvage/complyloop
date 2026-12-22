import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { jsonDownload } from "@/server/json-download";
import { assertExportRateLimit, RateLimitError } from "@/server/rate-limit";
import { loadEvidenceExport } from "@/server/reporting/evidence-queries";
import { frameworkForProject } from "@/server/reporting/report";
import {
  controlsInScope,
  requirementsInScope,
} from "@/server/workspace/project-scope";
import {
  getWorkspace,
  requireProjectAccess,
} from "@/server/workspace/workspace";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await params;
  const { userId } = await getWorkspace();
  const project = await requireProjectAccess(projectId, "project.view").catch(
    (error: unknown) => {
      if (error instanceof PublicError) return null;
      throw error;
    },
  );
  if (!project) {
    return new Response("No project connected.", { status: 404 });
  }
  if (userId) {
    try {
      await assertExportRateLimit(userId);
    } catch (error) {
      if (!(error instanceof RateLimitError)) throw error;
      return new Response("Too many export requests. Try again shortly.", {
        status: 429,
      });
    }
  }
  const { exported, requirements } = await loadEvidenceExport(project.id);
  const payload = {
    exportedAt: new Date().toISOString(),
    project: { name: project.name, connectedAt: project.createdAt },
    framework: frameworkForProject(project),
    controls: controlsInScope(project),
    requirements: requirementsInScope(requirements, project),
    evidence: exported.records,
    evidenceTotal: exported.total,
    evidenceLimit: exported.limit,
    truncated: exported.truncated,
  };
  return jsonDownload(payload, "evidence.json");
}
