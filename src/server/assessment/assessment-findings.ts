import "server-only";

import fs from "node:fs";

import { guidanceFor } from "@complyloop/analysis-core/catalog/registry";
import type {
  Finding,
  Remediation,
} from "@complyloop/analysis-core/contract/entities";
import type {
  FindingLocation,
  ProposedFix,
  RemediationSuggestion,
} from "@complyloop/analysis-core/contract/finding-types";
import { engineFor } from "@complyloop/analysis-core/contract/finding-types";
import {
  formatLocationRef,
  isDomLocation,
  isSiteLocation,
  isSourceLocation,
} from "@complyloop/analysis-core/contract/location";
import type {
  Control,
  Project,
} from "@complyloop/analysis-core/contract/project-types";
import { describeFix, previewFixedLine } from "@complyloop/analysis-core/fixes";
import { scanFile } from "@complyloop/analysis-core/scan";
import type { RawFinding } from "@complyloop/analysis-core/types";
import { resolveInside } from "@complyloop/analysis-core/workspace-path";

import { deterministicExplanation } from "@/ai/explainer";

import { appendEvidence, type ProjectRows } from "../workspace/project-rows";

/**
 * Identity across runs, so remediation state and dismissals survive.
 *
 * Source: snippet-first (line numbers drift); line only when a side has no
 * snippet. DOM: the node selector, since many contrast/name failures share
 * markup snippets.
 */
export function sameInstance(
  finding: { location: FindingLocation },
  raw: { location: FindingLocation },
): boolean {
  const left = finding.location;
  const right = raw.location;
  if (left.kind !== right.kind) return false;
  if (isSourceLocation(left) && isSourceLocation(right)) {
    if (left.filePath !== right.filePath) return false;
    if (hasSnippet(left.snippet) && hasSnippet(right.snippet)) {
      return (
        normalizeSourceSnippet(left.snippet) ===
        normalizeSourceSnippet(right.snippet)
      );
    }
    return left.line === right.line;
  }
  if (isDomLocation(left) && isDomLocation(right)) {
    if (left.url !== right.url) return false;
    const leftSelector = usableDomSelector(left.selector);
    const rightSelector = usableDomSelector(right.selector);
    if (leftSelector && rightSelector) {
      return leftSelector === rightSelector;
    }
    // Selector missing on either side — fall back to snippet identity.
    return left.snippet === right.snippet;
  }
  if (isSiteLocation(left) && isSiteLocation(right)) {
    return (
      left.detail === right.detail &&
      left.pages.length === right.pages.length &&
      left.pages.every((page, index) => page === right.pages[index])
    );
  }
  return false;
}

function usableDomSelector(selector: string): string {
  const trimmed = selector.trim();
  return trimmed && trimmed !== "(unknown)" ? trimmed : "";
}

function hasSnippet(snippet: string): boolean {
  return snippet.trim().length > 0;
}

/**
 * Whitespace runs collapse so formatting-only edits do not churn findings.
 * Case-sensitive: JSX source cannot be lowercased like DOM text.
 */
export function normalizeSourceSnippet(snippet: string): string {
  return snippet.replace(/\s+/g, " ").trim();
}

export function mergeFix(
  existing: ProposedFix | null,
  fresh: ProposedFix | null,
): ProposedFix | null {
  if (
    existing?.kind === "insert_attribute" &&
    fresh?.kind === "insert_attribute" &&
    existing.editable
  ) {
    return { ...fresh, value: existing.value };
  }
  return fresh;
}

/**
 * Re-locates this instance in the current source so fixes use current offsets.
 * Matches any finding kind of the same check (an inferred finding is a warning
 * that can still carry a fix); DOM findings are not relocatable here.
 */
export function locateFindingInProject(
  rootPath: string,
  finding: Pick<Finding, "checkId" | "location">,
): RawFinding | undefined {
  const location = finding.location;
  if (!isSourceLocation(location)) return undefined;
  const hits = scanFile(rootPath, location.filePath).filter(
    (candidate) => candidate.checkId === finding.checkId,
  );
  return hits.find((candidate) => {
    if (!isSourceLocation(candidate.location)) return false;
    if (
      hasSnippet(location.snippet) &&
      hasSnippet(candidate.location.snippet)
    ) {
      return (
        normalizeSourceSnippet(candidate.location.snippet) ===
        normalizeSourceSnippet(location.snippet)
      );
    }
    return candidate.location.line === location.line;
  });
}

/** Per-run file text, so a shared file is read once. */
export type FileTextCache = Map<string, string>;

function readFileText(
  cache: FileTextCache | undefined,
  absolutePath: string,
): string {
  if (!cache) return fs.readFileSync(absolutePath, "utf8");
  const cached = cache.get(absolutePath);
  if (cached !== undefined) return cached;
  const text = fs.readFileSync(absolutePath, "utf8");
  cache.set(absolutePath, text);
  return text;
}

export function buildSuggestion(
  rootPath: string,
  raw: Pick<RawFinding, "location" | "fix">,
  fileTextCache?: FileTextCache,
): RemediationSuggestion | null {
  if (!raw.fix) return null;
  if (!isSourceLocation(raw.location)) return null;
  const text = readFileText(
    fileTextCache,
    resolveInside(rootPath, raw.location.filePath),
  );
  return {
    description: describeFix(raw.fix),
    proposedSnippet: previewFixedLine(text, raw.fix, raw.location.line),
    provenance: "deterministic",
    confidence: "high",
    generatedAt: new Date().toISOString(),
  };
}

function findingLocationMatchesScope(
  location: FindingLocation,
  scopedFileSet: Set<string> | null,
): boolean {
  if (!scopedFileSet) return true;
  if (!isSourceLocation(location)) return true;
  return scopedFileSet.has(location.filePath);
}

export interface ReconcileControlFindingsInput {
  rows: ProjectRows;
  project: Project;
  control: Control;
  assessmentId: string;
  rootPath: string;
  rawForControl: RawFinding[];
  openFindings: Finding[];
  dismissedFindings: Finding[];
  resolvedFindings?: Finding[];
  scopedFileSet: Set<string> | null;
  runtimeRan: boolean;
  runtimeScannedRoutes?: ReadonlySet<string>;
  runtimeFailedRoutes?: ReadonlySet<string>;
  /** The check's runtime probe failed: its absence of findings proves nothing. */
  probeFailed?: boolean;
  /** Untied run: still closes its own origin's findings, never statuses. */
  untiedRuntimeOrigin?: string;
  fileTextCache?: FileTextCache;
  onFindingResolved: (finding: Finding) => void;
}

function pathnameOfLocation(finding: Finding): string | null {
  if (!isDomLocation(finding.location)) return null;
  try {
    const pathname = new URL(finding.location.url).pathname.replace(/\/+$/, "");
    return pathname === "" ? "/" : pathname;
  } catch {
    return null;
  }
}

function originOfLocation(finding: Finding): string | undefined {
  const url = isDomLocation(finding.location)
    ? finding.location.url
    : isSiteLocation(finding.location)
      ? finding.location.pages[0]
      : undefined;
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function isRuntimeOwnedFinding(finding: Finding): boolean {
  if (isDomLocation(finding.location) || isSiteLocation(finding.location)) {
    return true;
  }
  return engineFor(finding) === "runtime";
}

export function shouldResolveOpenFinding(input: {
  finding: Finding;
  scopedFileSet: Set<string> | null;
  runtimeRan: boolean;
  untiedRuntimeOrigin?: string;
  runtimeScannedRoutes?: ReadonlySet<string>;
  runtimeFailedRoutes?: ReadonlySet<string>;
  probeFailed?: boolean;
}): boolean {
  if (isRuntimeOwnedFinding(input.finding)) {
    if (input.probeFailed) return false;
    const route = isDomLocation(input.finding.location)
      ? pathnameOfLocation(input.finding)
      : null;
    if (route !== null) {
      if (input.runtimeFailedRoutes?.has(route)) return false;
      if (input.runtimeScannedRoutes?.has(route)) {
        if (
          input.untiedRuntimeOrigin === undefined ||
          originOfLocation(input.finding) === input.untiedRuntimeOrigin
        ) {
          return true;
        }
      }
    }
    if (input.runtimeRan) return true;
    return (
      input.untiedRuntimeOrigin !== undefined &&
      originOfLocation(input.finding) === input.untiedRuntimeOrigin
    );
  }
  if (
    !findingLocationMatchesScope(input.finding.location, input.scopedFileSet)
  ) {
    return false;
  }
  return true;
}

/** Matches hits to open findings, creates and resolves — one control, one run. */
export function reconcileControlFindings(
  input: ReconcileControlFindingsInput,
): void {
  const {
    rows,
    project,
    control,
    assessmentId,
    rootPath,
    rawForControl,
    openFindings,
    dismissedFindings,
    resolvedFindings = [],
    scopedFileSet,
    runtimeRan,
    runtimeScannedRoutes,
    runtimeFailedRoutes,
    probeFailed,
    untiedRuntimeOrigin,
    fileTextCache,
    onFindingResolved,
  } = input;
  const projectId = project.id;

  const matchedIds = new Set<string>();
  // Include rows created in this pass: axe can emit overlapping nodes.
  const matchPool = [...openFindings];
  for (const raw of rawForControl) {
    const redetected = dismissedFindings.find((finding) =>
      sameInstance(finding, raw),
    );
    if (redetected && redetected.dismissal?.reason !== "accepted_risk") {
      matchedIds.add(redetected.id);
      redetected.location = raw.location;
      continue;
    }
    if (redetected) {
      // Accepted risk re-opens (a durable risk is a requirement exception).
      // `detectedAt` stays: a fresh date would revoke later decisions.
      matchedIds.add(redetected.id);
      redetected.status = "open";
      redetected.dismissal = undefined;
      redetected.resolvedNote = undefined;
      redetected.assessmentId = assessmentId;
      redetected.kind = raw.kind;
      redetected.severity = raw.severity;
      redetected.confidence = raw.confidence;
      redetected.fix = mergeFix(redetected.fix, raw.fix);
      redetected.location = raw.location;
      if (raw.analyzerId) redetected.analyzerId = raw.analyzerId;
      if (raw.analyzerRuleId) redetected.analyzerRuleId = raw.analyzerRuleId;
      if (raw.analyzerVersion) redetected.analyzerVersion = raw.analyzerVersion;
      if (raw.contributingAnalyzers?.length) {
        redetected.contributingAnalyzers = raw.contributingAnalyzers;
      }
      if (!matchPool.includes(redetected)) matchPool.push(redetected);
      appendEvidence(rows, {
        kind: "finding",
        summary: `${redetected.checkId}: ${formatLocationRef(redetected.location)} re-detected after dismissal`,
        projectId,
        controlId: control.id,
        findingId: redetected.id,
        assessmentId,
        detail: { event: "re-detected" },
      });
      continue;
    }
    const existing = matchPool.find((finding) => sameInstance(finding, raw));
    if (existing) {
      matchedIds.add(existing.id);
      // Write-once: bumping it every match would rewrite every open finding
      // each run. Liveness comes from resolves + per-run evidence.
      existing.fix = mergeFix(existing.fix, raw.fix);
      existing.location = raw.location;
      existing.kind = raw.kind;
      existing.severity = raw.severity;
      existing.confidence = raw.confidence;
      if (raw.analyzerId) existing.analyzerId = raw.analyzerId;
      if (raw.analyzerRuleId) existing.analyzerRuleId = raw.analyzerRuleId;
      if (raw.analyzerVersion) existing.analyzerVersion = raw.analyzerVersion;
      if (raw.contributingAnalyzers?.length) {
        existing.contributingAnalyzers = raw.contributingAnalyzers;
      }
    } else {
      const regressed = newestMatching(resolvedFindings, raw);
      createFinding(
        rows,
        project,
        rootPath,
        control.id,
        assessmentId,
        raw,
        fileTextCache,
        regressed?.id,
      );
      const created = rows.findings[rows.findings.length - 1];
      if (created) {
        matchPool.push(created);
        matchedIds.add(created.id);
      }
    }
  }

  for (const finding of openFindings) {
    if (matchedIds.has(finding.id)) continue;
    if (
      !shouldResolveOpenFinding({
        finding,
        scopedFileSet,
        runtimeRan,
        runtimeScannedRoutes,
        runtimeFailedRoutes,
        probeFailed,
        untiedRuntimeOrigin,
      })
    ) {
      continue;
    }
    finding.status = "resolved";
    finding.resolvedNote = "No longer detected by the latest assessment.";
    appendEvidence(rows, {
      kind: "finding",
      summary: `${finding.checkId}: ${formatLocationRef(finding.location)} no longer detected`,
      projectId,
      controlId: control.id,
      findingId: finding.id,
      assessmentId,
      detail: { event: "resolved" },
    });
    onFindingResolved(finding);
  }
}

function newestMatching(
  findings: readonly Finding[],
  raw: RawFinding,
): Finding | undefined {
  let newest: Finding | undefined;
  for (const finding of findings) {
    if (!sameInstance(finding, raw)) continue;
    if (!newest || finding.detectedAt > newest.detectedAt) newest = finding;
  }
  return newest;
}

export function createFinding(
  rows: ProjectRows,
  project: Project,
  rootPath: string,
  controlId: string,
  assessmentId: string,
  raw: RawFinding,
  fileTextCache?: FileTextCache,
  regressionOf?: string,
): void {
  const now = new Date().toISOString();
  const guidance = guidanceFor(raw.checkId);
  const finding: Finding = {
    id: crypto.randomUUID(),
    projectId: project.id,
    controlId,
    assessmentId,
    checkId: raw.checkId,
    status: "open",
    kind: raw.kind,
    severity: raw.severity,
    confidence: raw.confidence,
    reason: raw.reason,
    location: raw.location,
    analyzerId: raw.analyzerId,
    analyzerRuleId: raw.analyzerRuleId,
    analyzerVersion: raw.analyzerVersion,
    contributingAnalyzers: raw.contributingAnalyzers,
    fix: raw.fix,
    explanations: [deterministicExplanation(raw.reason, guidance)],
    detectedAt: now,
    ...(regressionOf ? { regressionOf } : {}),
  };
  rows.findings.push(finding);

  const suggestion = buildSuggestion(rootPath, raw, fileTextCache);
  const remediation: Remediation = {
    id: crypto.randomUUID(),
    findingId: finding.id,
    status: suggestion ? "suggested" : "detected",
    suggestion,
    // No seeded `history[]`: the timeline reads evidence; the field is legacy.
    history: [],
  };
  rows.remediations.push(remediation);

  appendEvidence(rows, {
    kind: "finding",
    summary: `${raw.checkId}: ${formatLocationRef(raw.location)} — ${raw.reason}`,
    projectId: project.id,
    controlId,
    findingId: finding.id,
    assessmentId,
    detail: {
      event: "detected",
      ...(regressionOf ? { regressionOf } : {}),
      ...(raw.analyzerId ? { analyzerId: raw.analyzerId } : {}),
      ...(raw.analyzerRuleId ? { analyzerRuleId: raw.analyzerRuleId } : {}),
      ...(raw.analyzerVersion ? { analyzerVersion: raw.analyzerVersion } : {}),
      ...(raw.validationInput ? { validationInput: raw.validationInput } : {}),
      ...(raw.validationRules?.length
        ? { validationRules: raw.validationRules }
        : {}),
      ...(raw.doctypeIncludedInInput !== undefined
        ? { doctypeIncludedInInput: raw.doctypeIncludedInInput }
        : {}),
      ...(raw.contributingAnalyzers?.length
        ? { contributingAnalyzers: raw.contributingAnalyzers }
        : {}),
    },
  });
  if (suggestion) {
    // Without this row the evidence timeline would start at approval.
    appendEvidence(rows, {
      kind: "remediation_suggested",
      summary: `Remediation suggested for ${raw.checkId} at ${formatLocationRef(raw.location)}`,
      projectId: project.id,
      controlId,
      findingId: finding.id,
      assessmentId,
      detail: { note: suggestion.description },
    });
  }
}
