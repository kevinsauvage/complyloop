import "server-only";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { emptyWorkspaceSlice } from "@complyloop/db/types";

import { parseEntityId } from "@/core/actions/validate";

import { loadOrgAiExport } from "../ai/ai-config";
import { assertExportRateLimit } from "../rate-limit";
import { exportOrgData, loadOrgExportData } from "./orgs";
import { getWorkspace } from "./workspace";

const MAX_EXPORT_PROJECTS = 50;

export interface OrgExport {
  slug: string;
  payload: Record<string, unknown>;
}

/** Owner-only, checked before the expensive load. */
export async function loadOrgExport(orgIdRaw: string): Promise<OrgExport> {
  const orgId = parseEntityId(orgIdRaw);
  const { userId, organizations, projects, access } = await getWorkspace();
  if (!userId) {
    throw new PublicError("Sign in to export organization data.", "forbidden");
  }
  const membership = access.memberships.find(
    (candidate) => candidate.orgId === orgId && candidate.userId === userId,
  );
  if (membership?.role !== "owner") {
    throw new PublicError(
      "Only the organization owner can export organization data.",
      "forbidden",
    );
  }
  await assertExportRateLimit(userId);
  const orgProjects = projects.filter((project) => project.orgId === orgId);
  const projectIds = orgProjects.map((project) => project.id);
  if (projectIds.length > MAX_EXPORT_PROJECTS) {
    throw new PublicError(
      `Organization has ${projectIds.length} projects; exports are limited to ${MAX_EXPORT_PROJECTS} projects. Export each project separately from its Evidence page.`,
      "export_too_large",
    );
  }
  const { history, evidenceTruncatedProjectIds, findingsTruncatedProjectIds } =
    await loadOrgExportData(projectIds);
  const payload = exportOrgData(
    {
      ...emptyWorkspaceSlice(),
      organizations,
      memberships: [...access.memberships],
      projects: orgProjects,
      ...history,
    },
    orgId,
    userId,
    { evidenceTruncatedProjectIds, findingsTruncatedProjectIds },
  );
  const org = organizations.find((candidate) => candidate.id === orgId);
  return {
    slug: org?.slug ?? orgId,
    // AI routing metadata, never the key envelope (see loadOrgAiExport).
    payload: { ...payload, ai: await loadOrgAiExport(orgId) },
  };
}
