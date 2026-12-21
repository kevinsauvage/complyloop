import "server-only";

import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
import type {
  EvidenceRecord,
  Finding,
  Remediation,
} from "@complyloop/analysis-core/contract/entities";
import { formatLocationRef } from "@complyloop/analysis-core/contract/location";
import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { getDrizzle } from "@complyloop/db/postgres";
import { listFindingIdsForQueue } from "@complyloop/db/repo/findings";

import {
  type FilterFindingsContext,
  type FindingListParams,
  findingQueuePosition,
  orderedFindingIdsForQueue,
  parseFindingListParams,
} from "@/core/filter-params/findings";
import type { FindingActView } from "@/core/findings/finding-act";
import { findingAct } from "@/core/findings/finding-act";
import { aiStatusForOrg } from "@/server/ai/ai-config";
import { aiUnavailableCopy } from "@/server/ai/types";
import {
  latestPatchState,
  pullRequestUrlFromEvidence,
} from "@/server/assessment/ai-fix";
import { buildDeveloperHandoff } from "@/server/assessment/handoff";
import { listEvidenceForFindingScoped } from "@/server/reporting/evidence-queries";
import { displayControl } from "@/server/reporting/report";
import { findingSqlFilters } from "@/server/workspace/findings-view";
import type { ProjectCapabilities } from "@/server/workspace/project-capabilities";
import { loadProjectPage } from "@/server/workspace/project-page";
import { getProjectRuntime } from "@/server/workspace/project-runtime";
import { findingsInScope } from "@/server/workspace/project-scope";
import {
  requireFinding,
  requireRemediationForFinding,
} from "@/server/workspace/workspace";

export type FindingDetailView =
  | { finding: null }
  | {
      finding: Finding;
      project: Project;
      caps: ProjectCapabilities;
      remediation: Remediation;
      control: ReturnType<typeof displayControl>;
      chronologicalEvidence: EvidenceRecord[];
      evidence: EvidenceRecord[];
      prUrl: string | null;
      patchState: ReturnType<typeof latestPatchState>;
      aiAvailable: boolean;
      aiUnavailableMessage: string | null;
      act: FindingActView;
      handoff: ReturnType<typeof buildDeveloperHandoff> | null;
      queuePosition: ReturnType<typeof findingQueuePosition>;
      listParams: FindingListParams;
      /** Approving against outdated code is the failure mode. Unstamped legacy rows read as fresh. */
      suggestionStale: boolean;
    };

export async function loadFindingDetailView(
  projectId: string,
  findingId: string,
  rawParams: Record<string, string | string[] | undefined>,
): Promise<FindingDetailView> {
  const listParams = parseFindingListParams(rawParams);

  const [page, finding, remediation] = await Promise.all([
    loadProjectPage(projectId),
    requireFinding(findingId).catch(() => null),
    requireRemediationForFinding(findingId).catch((error: unknown) => {
      if (error instanceof PublicError) return null;
      throw error;
    }),
  ]);
  // Finding ids are global: a mismatched project 404s instead of leaking another project's finding.
  if (!finding || finding.projectId !== projectId || !remediation) {
    return { finding: null };
  }

  const { project, caps } = page;

  const control = displayControl(finding.controlId, project);
  const [evidence, queueIds, aiStatus] = await Promise.all([
    listEvidenceForFindingScoped(finding.id),
    loadFindingQueueIds(project, listParams),
    aiStatusForOrg(project.orgId),
  ]);
  const chronologicalEvidence = [...evidence].reverse();
  const aiAvailable = aiStatus.available;
  const aiUnavailableMessage = aiAvailable
    ? null
    : aiUnavailableCopy(aiStatus.reason);
  const prUrl = pullRequestUrlFromEvidence(chronologicalEvidence);
  const patchState = latestPatchState(chronologicalEvidence);
  const githubConnected = Boolean(project.github?.fullName);
  const act = findingAct({
    finding,
    remediation,
    canRemediate: caps.canRemediate,
    prUrl,
    aiAvailable,
    aiUnavailableMessage,
    patchReady: patchState.status === "ready",
    githubConnected,
  });
  const handoff = act.showHandoff
    ? buildDeveloperHandoff(project, control, finding, remediation)
    : null;

  const queuePosition = findingQueuePosition(queueIds, finding.id);

  const suggestionEvidence = [...evidence]
    .reverse()
    .find(
      (record) =>
        (record.kind === "ai_remediation_suggested" ||
          record.kind === "ai_patch_ready") &&
        typeof record.detail?.locationRef === "string",
    );
  const stampedLocation = suggestionEvidence?.detail?.locationRef as
    string | undefined;
  const suggestionStale = Boolean(
    remediation.suggestion &&
    stampedLocation &&
    stampedLocation !== formatLocationRef(finding.location),
  );

  return {
    finding,
    project,
    caps,
    remediation,
    control,
    chronologicalEvidence,
    evidence,
    prUrl,
    patchState,
    aiAvailable,
    aiUnavailableMessage,
    act,
    handoff,
    queuePosition,
    listParams,
    suggestionStale,
  };
}

async function loadFindingQueueIds(
  project: Project,
  listParams: FindingListParams,
): Promise<string[]> {
  if (listParams.q) {
    const runtime = await getProjectRuntime(project.id, {
      findingStatuses: [listParams.tab],
    });
    const context: FilterFindingsContext = {
      controls: shippedCatalog().controls,
      remediationStatusFor: (findingId) =>
        runtime.remediations.find((row) => row.findingId === findingId)?.status,
    };
    return orderedFindingIdsForQueue(
      findingsInScope(runtime.findings, project),
      listParams,
      context,
    );
  }
  return listFindingIdsForQueue(await getDrizzle(), project.id, {
    statuses: [listParams.tab],
    ...findingSqlFilters(project, listParams),
  });
}
