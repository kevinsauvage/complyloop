/** All status law lives in analysis-core (`deriveStatusForCheck`); never re-map check ids here. */
import "server-only";

import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
import { deriveStatusForCheck } from "@complyloop/analysis-core/check-authority";
import {
  type EvidenceRecord,
  type Finding,
  type Requirement,
} from "@complyloop/analysis-core/contract/entities";
import {
  type Control,
  type Project,
} from "@complyloop/analysis-core/contract/project-types";
import {
  hasViolationsSinceDecision,
  isStickyHumanDecision,
} from "@complyloop/analysis-core/contract/requirement-status";
import type { RequirementStatus } from "@complyloop/analysis-core/contract/statuses";
import type { DrizzleDb } from "@complyloop/db/postgres";
import { listOpenFindingsForControls } from "@complyloop/db/repo/findings";
import { newEvidenceRecord } from "@complyloop/db/repo/mappers";
import { listRequirementsForControls } from "@complyloop/db/repo/requirements";

import { stickyDecisionAt } from "@/core/requirements/masked-findings";
import {
  clearRequirementHumanDetermination,
  exceptionHasLapsed,
} from "@/core/requirements/requirement-human-determination";

import type { ProjectRows } from "../workspace/project-rows";
import { controlsInScope } from "../workspace/project-scope";

/** Human exceptions and human passes block automated status overwrite. */
function requirementIsSticky(requirement: Requirement | undefined): boolean {
  if (!requirement) return false;
  return isStickyHumanDecision({
    determination: requirement.determination,
    hasException: Boolean(requirement.exception),
    hasHumanPass: Boolean(requirement.humanPass),
  });
}

export interface ClearExpiredExceptionsResult {
  requirements: Requirement[];
  evidence: EvidenceRecord[];
}

export function clearExpiredExceptions(
  requirements: ReadonlyArray<Requirement>,
  projectId: string,
  now = new Date(),
): ClearExpiredExceptionsResult {
  const evidence: EvidenceRecord[] = [];
  const updated: Requirement[] = [];
  const controlById = new Map(
    shippedCatalog().controls.map((control) => [control.id, control]),
  );

  for (const original of requirements) {
    if (original.projectId !== projectId) continue;
    const exception = original.exception;
    if (!exception || !exceptionHasLapsed(exception, now.getTime())) continue;

    const control = controlById.get(original.controlId);
    const requirement: Requirement = {
      ...original,
      determination: "automated",
      updatedAt: now.toISOString(),
    };
    delete requirement.exception;
    updated.push(requirement);
    evidence.push(
      newEvidenceRecord({
        kind: "requirement_exception_cleared",
        summary: `${control?.code ?? requirement.controlId} temporary exception expired`,
        projectId,
        controlId: requirement.controlId,
        detail: { previousException: exception, expired: true },
      }),
    );
  }

  return { requirements: updated, evidence };
}

export interface RefreshRequirementStatusesOptions {
  assessmentId?: string;
  changeContext?: string;
  runtimeRan?: boolean;
  siteLevelChecksRan?: boolean;
  htmlValidateRan?: boolean;
  failedCheckIds?: ReadonlySet<string>;
  /** A one-page re-check cannot clear "unable to verify" into a pass. */
  holdUnableToVerify?: boolean;
  applicabilityFacts?: ReadonlyMap<string, string>;
  filesScanned?: number;
  controls?: readonly Control[];
}

export interface RefreshRequirementStatusesResult {
  requirements: Requirement[];
  evidence: EvidenceRecord[];
}

export function upsertRequirementsById(
  existing: ReadonlyArray<Requirement>,
  updates: ReadonlyArray<Requirement>,
): Requirement[] {
  const byId = new Map(
    existing.map((requirement) => [requirement.id, requirement]),
  );
  for (const requirement of updates) {
    byId.set(requirement.id, requirement);
  }
  return [...byId.values()];
}

type TrackRequirement = (requirement: Requirement) => void;

/** A manual control stays `unable_to_verify` until a person decides or a human-review finding is open. */
function deriveManualStatus(
  openFindings: readonly Finding[],
): RequirementStatus {
  if (openFindings.some((finding) => finding.kind === "violation")) {
    return "failed";
  }
  return openFindings.length > 0 ? "needs_review" : "unable_to_verify";
}

function applyDerivedStatusChange(input: {
  existing: Requirement;
  status: RequirementStatus;
  control: Control;
  projectId: string;
  assessmentId: string | undefined;
  changeContext: string | undefined;
  applicabilityFacts: ReadonlyMap<string, string> | undefined;
  now: string;
  track: TrackRequirement;
  evidence: EvidenceRecord[];
}): void {
  const {
    existing,
    status,
    control,
    projectId,
    assessmentId,
    changeContext,
    applicabilityFacts,
    now,
    track,
    evidence,
  } = input;
  if (existing.status === status) return;

  const regression = existing.status === "passed" && status === "failed";
  const attribution = regression && changeContext ? ` — ${changeContext}` : "";
  evidence.push(
    newEvidenceRecord({
      kind: "requirement_status_changed",
      summary: `${control.code} (${control.title}): ${existing.status} → ${status}${regression ? " — compliance regression" : ""}${attribution}`,
      projectId,
      controlId: control.id,
      assessmentId,
      detail: {
        from: existing.status,
        to: status,
        regression,
        changeContext: regression ? changeContext : undefined,
        ...(status === "not_applicable" && control.checkId
          ? {
              applicabilityFact:
                applicabilityFacts?.get(control.checkId) ??
                "Criterion does not apply on audited pages.",
            }
          : {}),
      },
    }),
  );
  track({
    ...existing,
    status,
    determination: "automated",
    updatedAt: now,
  });
}

/** The decision judged the findings a person saw, not later regressions; the cleared decision stays in evidence. */
function rearmStickyDecision(input: {
  existing: Requirement;
  decisionAt: string | undefined;
  openFindings: readonly Finding[];
  control: Control;
  projectId: string;
  assessmentId: string | undefined;
  now: string;
  track: TrackRequirement;
  evidence: EvidenceRecord[];
}): Requirement {
  const {
    existing,
    decisionAt,
    openFindings,
    control,
    projectId,
    assessmentId,
    now,
    track,
    evidence,
  } = input;
  const decidedAt = Date.parse(decisionAt ?? "");
  const newViolationIds = openFindings
    .filter(
      (finding) =>
        finding.kind === "violation" &&
        Date.parse(finding.detectedAt) > decidedAt,
    )
    .map((finding) => finding.id);
  const field = existing.exception ? "exception" : "humanPass";
  const cleared: Requirement = {
    ...clearRequirementHumanDetermination(existing, field),
    updatedAt: now,
  };
  evidence.push(
    newEvidenceRecord({
      kind:
        field === "exception"
          ? "requirement_exception_cleared"
          : "requirement_human_pass_cleared",
      summary: `${control.code} ${field === "exception" ? "exception" : "human pass"} re-opened — ${newViolationIds.length} new finding${newViolationIds.length === 1 ? "" : "s"} detected after the decision`,
      projectId,
      controlId: control.id,
      assessmentId,
      detail: {
        reopened: true,
        ...(field === "exception"
          ? { previousException: existing.exception }
          : { previousHumanPass: existing.humanPass }),
        decisionAt,
        newViolationFindingIds: newViolationIds,
      },
    }),
  );
  track(cleared);
  return cleared;
}

function refreshRequirementForControl(
  workingByControlId: Map<string, Requirement>,
  openFindingsByControlId: ReadonlyMap<string, Finding[]>,
  projectId: string,
  control: Control,
  options: RefreshRequirementStatusesOptions & { now: string },
  touchedById: Map<string, Requirement>,
  evidence: EvidenceRecord[],
): void {
  const {
    assessmentId,
    changeContext,
    runtimeRan,
    siteLevelChecksRan,
    htmlValidateRan,
    failedCheckIds,
    holdUnableToVerify,
    applicabilityFacts,
    filesScanned,
    now,
  } = options;

  const track: TrackRequirement = (requirement) => {
    workingByControlId.set(requirement.controlId, requirement);
    touchedById.set(requirement.id, requirement);
  };

  let existing = workingByControlId.get(control.id);
  const openFindings = openFindingsByControlId.get(control.id) ?? [];
  // Sticky until cleared, expired, or re-armed by a violation the decision never judged.
  if (existing && requirementIsSticky(existing)) {
    const decisionAt = stickyDecisionAt(existing);
    if (!hasViolationsSinceDecision(openFindings, decisionAt)) return;
    existing = rearmStickyDecision({
      existing,
      decisionAt,
      openFindings,
      control,
      projectId,
      assessmentId,
      now,
      track,
      evidence,
    });
  }

  const derived =
    control.checkId === null
      ? deriveManualStatus(openFindings)
      : deriveStatusForCheck(control.checkId, openFindings, {
          runtimeRan,
          siteLevelChecksRan,
          htmlValidateRan,
          failedCheckIds,
          applicabilityFacts,
          filesScanned,
        });
  const status =
    holdUnableToVerify === true &&
    existing?.status === "unable_to_verify" &&
    derived === "passed"
      ? "unable_to_verify"
      : derived;

  if (!existing) {
    track({
      id: crypto.randomUUID(),
      projectId,
      controlId: control.id,
      status,
      determination: "automated",
      updatedAt: now,
    });
    return;
  }

  applyDerivedStatusChange({
    existing,
    status,
    control,
    projectId,
    assessmentId,
    changeContext,
    applicabilityFacts,
    now,
    track,
    evidence,
  });
}

function scopedControlsForRefresh(
  project: Project | undefined,
  controlIds: readonly string[] | undefined,
  catalog: readonly Control[] | undefined,
): Control[] {
  const base = project
    ? controlsInScope(project, catalog)
    : [...(catalog ?? shippedCatalog().controls)];
  if (!controlIds) return [...base];
  const controlIdSet = new Set(controlIds);
  return base.filter((control) => controlIdSet.has(control.id));
}

export function refreshRequirementStatuses(input: {
  project: Project;
  findings: ReadonlyArray<Finding>;
  requirements: ReadonlyArray<Requirement>;
  controlIds?: readonly string[];
  options?: RefreshRequirementStatusesOptions;
}): RefreshRequirementStatusesResult {
  const { project, findings, controlIds } = input;
  const options = input.options ?? {};
  const now = new Date().toISOString();
  const workingByControlId = new Map(
    input.requirements
      .filter((requirement) => requirement.projectId === project.id)
      .map((requirement) => [
        requirement.controlId,
        structuredClone(requirement),
      ]),
  );
  const touchedById = new Map<string, Requirement>();
  const evidence: EvidenceRecord[] = [];
  const scoped = scopedControlsForRefresh(
    project,
    controlIds,
    options.controls,
  );

  const openFindingsByControlId = new Map<string, Finding[]>();
  for (const finding of findings) {
    if (finding.projectId !== project.id || finding.status !== "open") continue;
    const list = openFindingsByControlId.get(finding.controlId);
    if (list) list.push(finding);
    else openFindingsByControlId.set(finding.controlId, [finding]);
  }

  for (const control of scoped) {
    refreshRequirementForControl(
      workingByControlId,
      openFindingsByControlId,
      project.id,
      control,
      { ...options, now },
      touchedById,
      evidence,
    );
  }

  return { requirements: [...touchedById.values()], evidence };
}

export function applyRequirementStatusRefresh(
  rows: ProjectRows,
  project: Project,
  options: RefreshRequirementStatusesOptions & {
    controlIds?: readonly string[];
  } = {},
): void {
  const { controlIds, ...refreshOptions } = options;
  if (controlIds !== undefined && controlIds.length === 0) return;
  const result = refreshRequirementStatuses({
    project,
    findings: rows.findings,
    requirements: rows.requirements,
    controlIds,
    options: refreshOptions,
  });
  rows.requirements = upsertRequirementsById(
    rows.requirements,
    result.requirements,
  );
  rows.evidence.push(...result.evidence);
}

export async function refreshRequirementsForControls(
  tx: DrizzleDb,
  project: Project,
  controlIds: readonly string[],
  options: RefreshRequirementStatusesOptions = {},
): Promise<RefreshRequirementStatusesResult> {
  if (controlIds.length === 0) return { requirements: [], evidence: [] };
  const [requirements, findings] = await Promise.all([
    listRequirementsForControls(tx, project.id, controlIds),
    listOpenFindingsForControls(tx, project.id, controlIds),
  ]);
  return refreshRequirementStatuses({
    project,
    findings,
    requirements,
    controlIds,
    options,
  });
}
