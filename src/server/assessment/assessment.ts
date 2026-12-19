import "server-only";

import {
  isCompositionSensitiveCheck,
  isPackageTwinSourceCheck,
  isRegisteredCheck,
  isRuntimeOnlyCheck,
} from "@complyloop/analysis-core/check-authority";
import {
  type Assessment,
  type EvidenceRecord,
  type Finding,
  type Remediation,
  type Requirement,
} from "@complyloop/analysis-core/contract/entities";
import type { Control } from "@complyloop/analysis-core/contract/project-types";
import { REQUIREMENT_STATUSES } from "@complyloop/analysis-core/contract/statuses";
import type { ScanRuntimeOptions } from "@complyloop/analysis-core/runtime/scan";
import { type RuntimePageScanner } from "@complyloop/analysis-core/runtime/scan";
import type { DnsLookup } from "@complyloop/analysis-core/runtime/url-safety";
import type { RawFinding } from "@complyloop/analysis-core/types";

import { countByStatus } from "@/core/assessment/assessment-helpers";
import type { AssessmentJobStage } from "@/core/assessment/assessment-jobs";

import { reportEvent } from "../observability";
import { appendEvidence } from "../workspace/project-rows";
import {
  assertAssessableCatalog,
  requirementsInScope,
} from "../workspace/project-scope";
import { verifyRemediationOnResolve } from "./assessment-auto-verify";
import { reconcileControlFindings } from "./assessment-findings";
import {
  type AssessmentScanResult,
  createStageTimer,
  scanAssessment,
} from "./assessment-scan";
import {
  type AssessmentPipelineInput,
  createAssessmentScratch,
} from "./assessment-scratch";
import { applyRequirementStatusRefresh } from "./assessment-status";
import { type CompareCommits, summarizeChanges } from "./monitor";

export interface RunAssessmentOptions {
  rootPath: string;
  /** Test injections. */
  runtimeScanner?: RuntimePageScanner;
  runtimeLookup?: DnsLookup;
  /** Test injection; `null` from production means "scan the whole tree". */
  compareCommits?: CompareCommits;
  /** Commit now live (`deployment_status` jobs). */
  deployedSha?: string;
  /**
   * False for a preview scan: findings still resolve in memory but remediation
   * auto-verification is skipped and nothing is persisted. Defaults to true.
   */
  authoritative?: boolean;
  controls?: readonly Control[];
  /** Best-effort progress hook; must never fail the run. */
  onStage?: (stage: AssessmentJobStage) => void;
  onRuntimeProgress?: ScanRuntimeOptions["onProgress"];
}

export interface AssessmentRunResult {
  assessment: Assessment;
  evidence: EvidenceRecord[];
  findings: Finding[];
  remediations: Remediation[];
  requirements: Requirement[];
  stageMs: Record<string, number>;
}

/**
 * Reconcile phase: match/create/resolve findings, refresh statuses, build the
 * record and its evidence. Mutates a scratch cloned from `input`; the caller
 * must hold the project write lock.
 */
export async function reconcileAssessment(
  input: AssessmentPipelineInput,
  scan: AssessmentScanResult,
  options: RunAssessmentOptions,
): Promise<AssessmentRunResult> {
  const { project } = input;
  const projectId = project.id;
  const { rootPath } = options;
  const {
    assessmentId,
    startedAt,
    sources,
    changes,
    changeContext,
    previousGitHead,
    sourcesUnchanged,
    scopedFileSet,
    rawFindings,
    filesScanned,
    scanMode,
    engines,
    runtime,
    stageMs,
  } = scan;

  const rows = createAssessmentScratch(input);
  const timed = createStageTimer(stageMs, options.onStage, projectId);
  const scoped = assertAssessableCatalog(project, options.controls);
  const runtimeAuthoritative = runtime.tied && runtime.complete;

  if (changes.length > 0) {
    appendEvidence(rows, {
      kind: "monitoring_changes_detected",
      summary: changeContext ?? summarizeChanges(changes),
      projectId,
      detail: {
        files: changes.map((change) => change.filePath),
        previousGitHead,
        gitHead: sources.gitHead,
      },
    });
  }

  const summary = await timed("reconcile", () => {
    const fileTextCache = new Map<string, string>();
    // Indexed once per run; rows created mid-pass are control-scoped, so the
    // upfront slices stay exact.
    const openByControl = new Map<string, Finding[]>();
    const dismissedByControl = new Map<string, Finding[]>();
    const resolvedByControl = new Map<string, Finding[]>();
    for (const finding of rows.findings) {
      if (finding.projectId !== project.id) continue;
      const target =
        finding.status === "open"
          ? openByControl
          : finding.status === "dismissed"
            ? dismissedByControl
            : resolvedByControl;
      const list = target.get(finding.controlId) ?? [];
      list.push(finding);
      target.set(finding.controlId, list);
    }
    const rawByCheckId = new Map<string, RawFinding[]>();
    for (const raw of rawFindings) {
      const list = rawByCheckId.get(raw.checkId) ?? [];
      list.push(raw);
      rawByCheckId.set(raw.checkId, list);
    }
    for (const control of scoped) {
      const checkId = control.checkId;
      if (checkId === null) continue;
      reconcileControlFindings({
        rows,
        project,
        control,
        assessmentId,
        rootPath,
        rawForControl: rawByCheckId.get(checkId) ?? [],
        openFindings: openByControl.get(control.id) ?? [],
        dismissedFindings: dismissedByControl.get(control.id) ?? [],
        resolvedFindings: resolvedByControl.get(control.id) ?? [],
        scopedFileSet,
        runtimeRan: runtimeAuthoritative,
        runtimeScannedRoutes: new Set(runtime.scannedRoutes),
        runtimeFailedRoutes: new Set(runtime.failedRoutes),
        probeFailed: runtime.failedCheckIds.has(checkId),
        untiedRuntimeOrigin: runtime.tied ? undefined : runtime.auditedOrigin,
        fileTextCache,
        onFindingResolved:
          options.authoritative === false
            ? () => {}
            : (finding) =>
                verifyRemediationOnResolve(rows, finding, assessmentId, {
                  scopedFileSet,
                  sourcesUnchanged,
                  rootPath,
                  runtimeOwnsCheck:
                    runtime.tied &&
                    (isCompositionSensitiveCheck(checkId) ||
                      isRuntimeOnlyCheck(checkId) ||
                      isPackageTwinSourceCheck(checkId)),
                }),
      });
    }
    // Orphan reconcile: a scope change or a retired check leaves findings the
    // per-control loop can never resolve. Close them with provenance (no
    // auto-verify — no confirmed fix).
    const scopedControlIds = new Set(scoped.map((control) => control.id));
    for (const finding of rows.findings) {
      if (finding.projectId !== project.id || finding.status !== "open") {
        continue;
      }
      const controlScoped = scopedControlIds.has(finding.controlId);
      const checkRegistered =
        finding.analyzerId === "human-review" ||
        isRegisteredCheck(finding.checkId);
      if (controlScoped && checkRegistered) continue;
      const retired = !checkRegistered;
      finding.status = "resolved";
      finding.resolvedNote = retired
        ? "Check retired from the assessment engine; no longer evaluated."
        : "Control removed from the assessment scope; no longer evaluated.";
      appendEvidence(rows, {
        kind: "finding",
        summary: retired
          ? `${finding.checkId}: check retired — finding closed`
          : `${finding.checkId}: control ${finding.controlId} out of scope — finding closed`,
        projectId,
        controlId: finding.controlId,
        findingId: finding.id,
        assessmentId,
        detail: {
          event: "resolved",
          reason: retired ? "check_retired" : "control_out_of_scope",
        },
      });
    }
    applyRequirementStatusRefresh(rows, project, {
      assessmentId,
      changeContext,
      runtimeRan: runtimeAuthoritative,
      siteLevelChecksRan: runtimeAuthoritative
        ? runtime.siteLevelChecksRan
        : undefined,
      htmlValidateRan: runtimeAuthoritative
        ? runtime.htmlValidateRan
        : undefined,
      failedCheckIds: runtimeAuthoritative ? runtime.failedCheckIds : undefined,
      applicabilityFacts: runtimeAuthoritative
        ? runtime.applicabilityFacts
        : undefined,
      filesScanned,
      controls: options.controls,
    });
    const scopedRequirements = requirementsInScope(rows.requirements, project);
    return countByStatus(scopedRequirements, REQUIREMENT_STATUSES);
  });

  const assessment: Assessment = {
    id: assessmentId,
    projectId,
    startedAt,
    completedAt: new Date().toISOString(),
    filesScanned,
    scanMode,
    engines,
    summary,
    sources,
    changesSincePrevious: changes,
  };

  const engineSummary = runtime.configured
    ? runtime.ran
      ? `; runtime ${runtime.pagesScanned} page(s)${runtime.tied ? "" : " (not tied to the scanned commit — advisory)"}`
      : `; runtime skipped (${runtime.error ?? "no pages"})`
    : "";

  appendEvidence(rows, {
    kind: "assessment_completed",
    summary: `Assessment of "${project.name}": ${filesScanned} files scanned (${scanMode})${engineSummary} — ${summary.passed} passed, ${summary.failed} failed, ${summary.needs_review} need review, ${summary.unable_to_verify} unable to verify${changes.length > 0 ? `; ${changes.length} file(s) changed since previous` : ""}`,
    projectId,
    assessmentId,
    detail: {
      ...summary,
      filesScanned,
      scanMode,
      engines,
      stageMs,
      totalMs: Date.now() - Date.parse(startedAt),
      changedFiles: changes.map((change) => change.filePath),
    },
  });

  reportEvent("assessment stage timings", {
    code: "assessment_stage_timing",
    projectId,
    assessmentId,
    ...stageMs,
  });

  return {
    assessment,
    evidence: rows.evidence,
    findings: rows.findings,
    remediations: rows.remediations,
    requirements: rows.requirements,
    stageMs,
  };
}

/** Scan then reconcile, for callers that already hold the rows (tests). */
export async function runAssessment(
  input: AssessmentPipelineInput,
  options: RunAssessmentOptions,
): Promise<AssessmentRunResult> {
  const scan = await scanAssessment(input, options);
  return reconcileAssessment(input, scan, options);
}
