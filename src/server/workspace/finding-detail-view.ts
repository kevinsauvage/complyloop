import "server-only";

import type {
  EvidenceRecord,
  Finding,
  Remediation,
} from "@complyloop/analysis-core/contract/entities";
import { formatLocationRef } from "@complyloop/analysis-core/contract/location";
import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { getDrizzle } from "@complyloop/db/postgres";
import { getAssessmentById } from "@complyloop/db/repo/assessments";
import { listFindingIdsForQueue } from "@complyloop/db/repo/findings";

import {
  type FindingListParams,
  findingQueuePosition,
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
import { effectiveBranch } from "@/server/github/tracked-branch";
import { listEvidenceForFindingScoped } from "@/server/reporting/evidence-queries";
import { displayControl } from "@/server/reporting/report";
import { findingSqlFilters } from "@/server/workspace/findings-view";
import type { ProjectCapabilities } from "@/server/workspace/project-capabilities";
import { loadProjectPage } from "@/server/workspace/project-page";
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
      /** The commit the location was read from, so the line still matches. */
      codeRef: string;
    };

/** Only "no such row" reads as not found: an outage must not look like deleted data. */
function nullIfUnknown(error: unknown): null {
  if (error instanceof PublicError) return null;
  throw error;
}

export async function loadFindingDetailView(
  projectId: string,
  findingId: string,
  rawParams: Record<string, string | string[] | undefined>,
): Promise<FindingDetailView> {
  const listParams = parseFindingListParams(rawParams);

  const [page, finding, remediation] = await Promise.all([
    loadProjectPage(projectId),
    requireFinding(findingId).catch(nullIfUnknown),
    requireRemediationForFinding(findingId).catch(nullIfUnknown),
  ]);
  // Finding ids are global: a mismatched project 404s instead of leaking another project's finding.
  if (!finding || finding.projectId !== projectId || !remediation) {
    return { finding: null };
  }

  const { project, caps } = page;

  const control = displayControl(finding.controlId, project);
  const [evidence, queueIds, aiStatus, assessment] = await Promise.all([
    listEvidenceForFindingScoped(finding.id),
    loadFindingQueueIds(project, listParams),
    aiStatusForOrg(project.orgId),
    getAssessmentById(await getDrizzle(), finding.assessmentId),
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
    codeRef:
      assessment?.sources?.gitHead ?? effectiveBranch(project.github) ?? "main",
  };
}

async function loadFindingQueueIds(
  project: Project,
  listParams: FindingListParams,
): Promise<string[]> {
  return listFindingIdsForQueue(await getDrizzle(), project.id, {
    statuses: [listParams.tab],
    ...findingSqlFilters(project, listParams),
  });
}
