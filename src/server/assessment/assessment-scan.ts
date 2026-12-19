import "server-only";

import { requiresFullTreeScan } from "@complyloop/analysis-core/check-authority";
import { checkRegistrySignature } from "@complyloop/analysis-core/checks/registry";
import {
  type Assessment,
  type AssessmentSources,
  type FileChange,
} from "@complyloop/analysis-core/contract/entities";
import type { AssessmentEngines } from "@complyloop/analysis-core/contract/finding-types";
import { mergeRawFindings } from "@complyloop/analysis-core/merge-findings";
import { checkIdsForFailedProbes } from "@complyloop/analysis-core/runtime/custom-checks/probe-checks";
import type { RuntimeScanResult } from "@complyloop/analysis-core/runtime/findings";
import { scanRuntime } from "@complyloop/analysis-core/runtime/scan";
import { DEFAULT_THEME_CONDITIONS } from "@complyloop/analysis-core/runtime/theme-conditions";
import { scanChangedFiles, scanProject } from "@complyloop/analysis-core/scan";
import type { RawFinding } from "@complyloop/analysis-core/types";

import { latestAssessmentFor } from "@/core/assessment/assessment-helpers";
import type { AssessmentJobStage } from "@/core/assessment/assessment-jobs";

import { compareProjectCommits } from "../github/github-connector";
import { reportWarning } from "../observability";
import { assertAssessableCatalog } from "../workspace/project-scope";
import type { RunAssessmentOptions } from "./assessment";
import { type AssessmentPipelineInput } from "./assessment-scratch";
import {
  assertCheckoutQuota,
  type CompareCommits,
  readRepoHead,
  resolveChanges,
  summarizeChanges,
} from "./monitor";
import { buildRuntimeCoverage } from "./runtime-coverage";

interface RuntimeScanEngineInput {
  pagesScanned: number;
  siteLevelChecksRan?: boolean;
  htmlValidateRan?: boolean;
  linkCheckRan?: boolean;
  probeFailures?: readonly string[];
  error?: string;
}

function buildAssessmentEngines(
  runtimeConfigured: boolean,
  runtimeRan: boolean,
  runtimeResult: RuntimeScanEngineInput,
  runtimeTied: boolean,
  auditedSha: string | undefined,
): AssessmentEngines {
  const scanFeatures: Array<
    NonNullable<AssessmentEngines["scanFeatures"]>[number]
  > = [];
  if (runtimeRan) {
    if (runtimeResult.siteLevelChecksRan) scanFeatures.push("site_level");
    if (runtimeResult.htmlValidateRan) scanFeatures.push("html_validate");
    if (runtimeResult.linkCheckRan) scanFeatures.push("link_check");
    if (runtimeConfigured) scanFeatures.push("theme_conditions");
  }

  return {
    ast: true,
    runtime: runtimeRan,
    runtimePagesScanned: runtimeResult.pagesScanned,
    ...(runtimeRan && auditedSha ? { runtimeAuditedSha: auditedSha } : {}),
    runtimeTied,
    scanFeatures: scanFeatures.length > 0 ? scanFeatures : undefined,
    themeConditions: runtimeConfigured
      ? [...DEFAULT_THEME_CONDITIONS]
      : undefined,
    runtimeError: runtimeResult.error,
  };
}

function originOf(url: string | undefined): string | undefined {
  try {
    return url ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
}

/** Route pathname of a runtime URL (query/hash dropped — preview tokens). */
function pathnameOfUrl(url: string): string | null {
  try {
    const pathname = new URL(url).pathname.replace(/\/+$/, "");
    return pathname === "" ? "/" : pathname;
  } catch {
    return null;
  }
}

/**
 * Output of the scan phase: read from the checkout, nothing persisted. The
 * worker scans once and reconciles inside the apply transaction, on rows
 * reloaded there, so a slow scan cannot reconcile stale rows.
 */
export interface AssessmentScanResult {
  assessmentId: string;
  startedAt: string;
  sources: AssessmentSources;
  changes: FileChange[];
  changeContext: string | undefined;
  previousGitHead: string | undefined;
  sourcesUnchanged: boolean;
  /** `null` = full-tree scan. */
  scopedFileSet: Set<string> | null;
  rawFindings: RawFinding[];
  filesScanned: number;
  scanMode: NonNullable<Assessment["scanMode"]>;
  engines: AssessmentEngines;
  runtime: {
    configured: boolean;
    ran: boolean;
    /** The audit served exactly the scanned commit; only then is it authority. */
    tied: boolean;
    /** Every configured route rendered; a partial run cannot pass site-level checks. */
    complete: boolean;
    auditedOrigin?: string;
    pagesScanned: number;
    scannedRoutes: readonly string[];
    failedRoutes: readonly string[];
    siteLevelChecksRan?: boolean;
    htmlValidateRan?: boolean;
    /** Check ids whose runtime probe crashed or timed out on an audited page. */
    failedCheckIds: ReadonlySet<string>;
    applicabilityFacts?: ReadonlyMap<string, string>;
    error?: string;
  };
  stageMs: Record<string, number>;
}

/**
 * Stage timer. Emits a start marker so a killed process still names the stage
 * it died in; the progress hook is best-effort and never fails the run.
 */
export function createStageTimer(
  stageMs: Record<string, number>,
  onStage: RunAssessmentOptions["onStage"],
  projectId: string,
): <T>(label: AssessmentJobStage, fn: () => Promise<T> | T) => Promise<T> {
  return async (label, fn) => {
    const start = Date.now();
    console.info(`[progress] assessment stage ${label} started`);
    try {
      onStage?.(label);
    } catch (error) {
      reportWarning("Assessment stage hook failed", {
        code: "assessment_stage_hook_failed",
        projectId,
        stage: label,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      return await fn();
    } finally {
      stageMs[label] = Date.now() - start;
    }
  };
}

/**
 * Scan phase: checkout → raw findings + source state. Reads `input`, mutates
 * nothing, writes no evidence.
 */
export async function scanAssessment(
  input: AssessmentPipelineInput,
  options: RunAssessmentOptions,
): Promise<AssessmentScanResult> {
  const { project } = input;
  const projectId = project.id;
  const { rootPath } = options;

  const startedAt = new Date().toISOString();

  const stageMs: Record<string, number> = {};
  const timed = createStageTimer(stageMs, options.onStage, projectId);

  const previous = latestAssessmentFor(input.assessments, projectId);
  const scoped = assertAssessableCatalog(project, options.controls);
  const scopeKey = `${checkRegistrySignature()}#${scoped
    .map((control) => control.id)
    .sort()
    .join(",")}`;
  const head = await readRepoHead(rootPath);
  const sourcesUnchanged =
    previous?.sources?.gitHead !== undefined &&
    head !== undefined &&
    previous.sources.gitHead === head &&
    previous.sources.controlScopeKey === scopeKey;

  const changeSet = await timed("changedetection", async () => {
    if (sourcesUnchanged) {
      return { changes: [] as FileChange[], removed: [], comparable: true };
    }
    await assertCheckoutQuota(rootPath);
    const compare: CompareCommits =
      options.compareCommits ??
      ((base, tip) => compareProjectCommits(project, base, tip));
    const resolved = await resolveChanges({
      previousHead: previous?.sources?.gitHead,
      head,
      compare,
    });
    if (
      previous?.sources?.gitHead !== undefined &&
      head !== undefined &&
      previous.sources.gitHead !== head &&
      !resolved.comparable
    ) {
      reportWarning("Change comparison unavailable; scanning the whole tree", {
        code: "assessment_change_compare_unavailable",
        projectId,
        previousGitHead: previous.sources.gitHead,
        gitHead: head,
      });
    }
    return resolved;
  });
  const sources: AssessmentSources = {
    gitHead: head,
    controlScopeKey: scopeKey,
  };
  const { changes, removed: deletedFiles } = changeSet;
  const changeContext =
    changes.length > 0 ? summarizeChanges(changes) : undefined;

  const changedJsx = changes
    .map((change) => change.filePath)
    .filter((filePath) => /\.(tsx|jsx)$/i.test(filePath));
  // A deleted file is never scanned, so its findings only clear through the
  // invalidation set.
  const deletedJsx = deletedFiles.filter((filePath) =>
    /\.(tsx|jsx)$/i.test(filePath),
  );
  const hasDeletion = deletedFiles.length > 0;
  // Cross-file checks and deletions invalidate per-file assumptions, as does an
  // incomparable range: all force a full-tree scan.
  const hasCrossFileChecks = scoped.some(
    (control) =>
      control.checkId !== null && requiresFullTreeScan(control.checkId),
  );
  const forceFullScan =
    !changeSet.comparable || hasDeletion || hasCrossFileChecks;
  const useScoped =
    changeSet.comparable &&
    previous?.sources?.gitHead !== undefined &&
    changedJsx.length > 0 &&
    !forceFullScan;

  const { astFindings, filesScanned, scanMode } = await timed("ast", () => {
    if (sourcesUnchanged) {
      // `filesScanned` keeps the previous count (not 0): standard-authority
      // derivation requires a real scan behind reused findings.
      return {
        astFindings: [] as RawFinding[],
        filesScanned: previous?.filesScanned ?? 0,
        scanMode: "reused" as const,
      };
    }
    if (useScoped) {
      const scopedScan = scanChangedFiles(rootPath, changedJsx);
      return {
        astFindings: scopedScan.findings,
        filesScanned: scopedScan.filesScanned,
        scanMode: scopedScan.scanMode,
      };
    }
    const fullScan = scanProject(rootPath);
    return {
      astFindings: fullScan.findings,
      filesScanned: fullScan.filesScanned,
      scanMode: fullScan.scanMode,
    };
  });
  const scopedFileSet = sourcesUnchanged
    ? new Set<string>()
    : useScoped
      ? new Set([...changedJsx, ...deletedJsx])
      : null;

  // Live checks hit the configured URL only; a deployment just says which
  // commit that URL now serves.
  const deployedSha = options.deployedSha ?? project.lastDeployment?.sha;
  const runtimeBaseUrl = project.runtimeBaseUrl;
  const runtimeConfigured = Boolean(runtimeBaseUrl?.trim());
  const runtimeResult = await timed("runtime", () =>
    runtimeConfigured
      ? scanRuntime({
          runtimeBaseUrl,
          runtimeRoutes: project.runtimeRoutes,
          browserConditions: DEFAULT_THEME_CONDITIONS,
          scanner: options.runtimeScanner,
          lookup: options.runtimeLookup,
          onProgress: options.onRuntimeProgress,
        })
      : Promise.resolve<RuntimeScanResult>({
          findings: [],
          pagesScanned: 0,
        }),
  );
  const runtimePageFailures = runtimeResult.pageFailures ?? [];
  const runtimeRan =
    runtimeConfigured &&
    runtimeResult.error === undefined &&
    runtimeResult.pagesScanned > 0;
  const runtimeComplete = runtimeRan && runtimePageFailures.length === 0;
  if (runtimeConfigured && !runtimeRan) {
    // Origin only, never the full URL (preview tokens).
    let previewOrigin: string | undefined;
    try {
      previewOrigin = new URL(runtimeBaseUrl as string).origin;
    } catch {
      previewOrigin = undefined;
    }
    reportWarning("runtime scan did not run", {
      code: "assessment_runtime_skipped",
      projectId,
      error: runtimeResult.error ?? "no pages",
      pagesScanned: runtimeResult.pagesScanned,
      previewOrigin,
    });
  }
  if (runtimeRan && runtimePageFailures.length > 0) {
    reportWarning("runtime scan covered only some routes", {
      code: "assessment_runtime_partial",
      projectId,
      pagesScanned: runtimeResult.pagesScanned,
      failedPages: runtimePageFailures.length,
    });
  }

  // Untied (static URL, or a SHA mismatch) is advisory: a regression that is
  // not deployed yet must not hide behind the previous deploy's DOM.
  const runtimeTied =
    runtimeRan &&
    head !== undefined &&
    deployedSha?.toLowerCase() === head.toLowerCase();

  const engines = buildAssessmentEngines(
    runtimeConfigured,
    runtimeRan,
    runtimeResult,
    runtimeTied,
    deployedSha,
  );

  // `null` (no route↔file map, or a partial run) keeps AST findings: a false
  // `passed` is worse than a duplicate finding.
  const runtimeCoverage =
    runtimeTied && runtimeComplete
      ? buildRuntimeCoverage(rootPath, runtimeResult.scannedRoutes ?? [])
      : null;

  const assessmentId = crypto.randomUUID();

  return {
    assessmentId,
    startedAt,
    sources,
    changes,
    changeContext,
    previousGitHead: previous?.sources?.gitHead,
    sourcesUnchanged,
    scopedFileSet,
    rawFindings: mergeRawFindings(
      astFindings,
      runtimeResult.findings,
      runtimeTied,
      runtimeCoverage,
    ),
    filesScanned,
    scanMode,
    engines,
    runtime: {
      configured: runtimeConfigured,
      ran: runtimeRan,
      tied: runtimeTied,
      complete: runtimeComplete,
      auditedOrigin: runtimeRan ? originOf(runtimeBaseUrl) : undefined,
      pagesScanned: runtimeResult.pagesScanned,
      scannedRoutes: runtimeResult.scannedRoutes ?? [],
      failedRoutes: runtimePageFailures
        .map((failure) => pathnameOfUrl(failure.url))
        .filter((route): route is string => route !== null),
      siteLevelChecksRan: runtimeResult.siteLevelChecksRan,
      htmlValidateRan: runtimeResult.htmlValidateRan,
      failedCheckIds: checkIdsForFailedProbes(
        runtimeResult.probeFailures ?? [],
      ),
      applicabilityFacts: runtimeResult.applicabilityFacts,
      error: runtimeResult.error,
    },
    stageMs,
  };
}
