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
import {
  checkIdsForFailedProbes,
  LINK_CHECK_PROBE_ID,
} from "@complyloop/analysis-core/runtime/custom-checks/probe-checks";
import {
  joinRuntimeUrl,
  runtimeRoutesFor,
} from "@complyloop/analysis-core/runtime/findings";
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
import {
  isRouteOutOfScope,
  reconcileControlFindings,
} from "./assessment-findings";
import { type AssessmentScanResult, createStageTimer } from "./assessment-scan";
import {
  type AssessmentPipelineInput,
  createAssessmentScratch,
} from "./assessment-scratch";
import { applyRequirementStatusRefresh } from "./assessment-status";
import { type CompareCommits, summarizeChanges } from "./monitor";
import { pathnameOfUrl } from "./runtime-coverage";

export interface RunAssessmentOptions {
  rootPath: string;
  runtimeScanner?: RuntimePageScanner;
  runtimeLookup?: DnsLookup;
  compareCommits?: CompareCommits;
  deployedSha?: string;
  controls?: readonly Control[];
  onStage?: (stage: AssessmentJobStage) => void;
  signal?: AbortSignal;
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

function unparsedSummary(files: ReadonlySet<string>): string {
  if (files.size === 0) return "";
  const shown = [...files].slice(0, 3).join(", ");
  return `; source checks not verified, ${files.size} file(s) could not be parsed: ${shown}${files.size > 3 ? ", …" : ""}`;
}

/** Mutates a scratch clone; the caller must hold the project write lock. */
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
    unparsedFiles,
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
        unparsedFiles,
        runtimeRan: runtimeAuthoritative,
        runtimeScannedRoutes: new Set(runtime.scannedRoutes),
        runtimeFailedRoutes: new Set(runtime.failedRoutes),
        probeFailed: runtime.failedCheckIds.has(checkId),
        untiedRuntimeOrigin: runtime.tied ? undefined : runtime.auditedOrigin,
        siteLevelChecksRan: runtime.siteLevelChecksRan,
        linkCrawl: runtime.linkCrawl,
        fileTextCache,
        onFindingResolved: (finding) =>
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
    // A scope change or retired check leaves findings the per-control loop never resolves:
    // close them with provenance, no auto-verify.
    const scopedControlIds = new Set(scoped.map((control) => control.id));
    const configuredRoutes = new Set(
      runtimeRoutesFor(project).flatMap((route) => {
        const pathname = pathnameOfUrl(
          joinRuntimeUrl(project.runtimeBaseUrl ?? "", route),
        );
        return pathname === null ? [] : [pathname];
      }),
    );
    for (const finding of rows.findings) {
      if (finding.projectId !== project.id || finding.status !== "open") {
        continue;
      }
      const controlScoped = scopedControlIds.has(finding.controlId);
      const checkRegistered =
        finding.analyzerId === "human-review" ||
        isRegisteredCheck(finding.checkId);
      const routeRemoved =
        runtime.ran &&
        finding.analyzerId !== "human-review" &&
        isRouteOutOfScope(finding, configuredRoutes, runtime.linkCrawl);
      if (controlScoped && checkRegistered && !routeRemoved) continue;
      const closure = !checkRegistered
        ? {
            reason: "check_retired",
            note: "Check retired from the assessment engine; no longer evaluated.",
            summary: "check retired",
          }
        : !controlScoped
          ? {
              reason: "control_out_of_scope",
              note: "Control removed from the assessment scope; no longer evaluated.",
              summary: `control ${finding.controlId} out of scope`,
            }
          : {
              reason: "route_out_of_scope",
              note: "Page removed from the audited routes; no longer evaluated.",
              summary: "page out of scope",
            };
      finding.status = "resolved";
      finding.resolvedNote = closure.note;
      appendEvidence(rows, {
        kind: "finding",
        summary: `${finding.checkId}: ${closure.summary} — finding closed`,
        projectId,
        controlId: finding.controlId,
        findingId: finding.id,
        assessmentId,
        detail: {
          event: "resolved",
          reason: closure.reason,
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
      failedCheckIds: runtimeAuthoritative
        ? new Set([
            ...runtime.failedCheckIds,
            ...(runtime.linkCrawl?.complete === false
              ? checkIdsForFailedProbes([LINK_CHECK_PROBE_ID])
              : []),
          ])
        : undefined,
      applicabilityFacts: runtimeAuthoritative
        ? runtime.applicabilityFacts
        : undefined,
      // A source check cannot pass while a file it covers was never read.
      filesScanned: unparsedFiles.size > 0 ? 0 : filesScanned,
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
    summary: `Assessment of "${project.name}": ${filesScanned} files scanned (${scanMode})${unparsedSummary(unparsedFiles)}${engineSummary} — ${summary.passed} passed, ${summary.failed} failed, ${summary.needs_review} need review, ${summary.unable_to_verify} unable to verify${changes.length > 0 ? `; ${changes.length} file(s) changed since previous` : ""}`,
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
      unparsedFiles: [...unparsedFiles],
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
