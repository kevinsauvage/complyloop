import { axeCorePackageVersion } from "../analyzer-versions.ts";
import {
  HEURISTIC_RUNTIME_DOWNGRADE,
  isAdvisoryCheck,
  isHeuristicCheck,
} from "../check-authority.ts";
import type { CheckId } from "../check-registry.ts";
import type { Confidence, Severity } from "../contract/statuses.ts";
import { dedupeRuntimeFindings } from "../merge-findings.ts";
import type { RawFinding } from "../types.ts";
import type { ApplicabilityObservation } from "./applicability.ts";
import { checkIdForAxeRule } from "./axe-map.ts";
import {
  describeAxeElement,
  htmlSnippet,
  selectorFromTarget,
} from "./dom-location.ts";
import { rawFindingFromDom } from "./raw-finding-from-dom.ts";
import { normalizeRoutes } from "./routes.ts";
import { runSiteLevelChecks } from "./site-level/checks.ts";
import type { LinkCrawl } from "./site-level/link-check.ts";
import type { RuntimePageSnapshot } from "./site-level/types.ts";

interface AxeNodeLike {
  html: string;
  target: string[];
  failureSummary?: string;
  elementLabel?: string;
}

export interface AxeViolationLike {
  id: string;
  impact?: string | null;
  description: string;
  help: string;
  nodes: AxeNodeLike[];
}

export interface RuntimeScanPageResult {
  passes?: ReadonlyArray<{ id: string; count: number }>;
  url: string;
  violations: AxeViolationLike[];
  /** 2xx, final URL still on the audited path, and rendered; anything else is "page not shown" (fail closed). */
  loadedCleanly?: boolean;
  finalUrl?: string;
  incomplete?: AxeViolationLike[];
  snapshot?: RuntimePageSnapshot;
  customFindings?: RawFinding[];
  htmlValidateFindings?: RawFinding[];
  htmlValidateRan?: boolean;
  applicabilityObservations?: ApplicabilityObservation[];
  probeFailures?: string[];
}

export interface RuntimeScanResult {
  findings: RawFinding[];
  pagesScanned: number;
  /** A page with zero findings still counts as covered; a failed page must not. */
  scannedRoutes?: string[];
  siteLevelChecksRan?: boolean;
  htmlValidateRan?: boolean;
  linkCheckRan?: boolean;
  linkCrawl?: LinkCrawl;
  applicabilityFacts?: ReadonlyMap<CheckId, string>;
  probeFailures?: string[];
  /** Sibling pages keep their findings; a total outage still surfaces as `error`. */
  pageFailures?: RuntimePageFailure[];
  error?: string;
}

export interface RuntimePageFailure {
  url: string;
  error: string;
}

function severityFromImpact(impact: string | null | undefined): Severity {
  switch (impact) {
    case "critical":
      return "critical";
    case "serious":
      return "serious";
    case "moderate":
      return "moderate";
    case "minor":
      return "minor";
    default:
      return "serious";
  }
}

/** axe `incomplete` means undecided, not failed: it never outranks a confirmed defect. */
function reviewSeverity(severity: Severity): Severity {
  return severity === "critical" || severity === "serious"
    ? "moderate"
    : severity;
}

function findingsFromAxeHits(
  page: RuntimeScanPageResult,
  hits: ReadonlyArray<AxeViolationLike>,
  kind: RawFinding["kind"],
  confidence: Confidence,
): RawFinding[] {
  const findings: RawFinding[] = [];
  for (const violation of hits) {
    const checkId = checkIdForAxeRule(violation.id);
    if (!checkId) continue;
    const heuristic = isHeuristicCheck(checkId) || isAdvisoryCheck(checkId);
    const asReview =
      kind === "warning" || violation.id === "frame-tested" || heuristic;
    for (const node of violation.nodes) {
      // Derive before truncation: Tailwind classes push visible text past the 200-char limit.
      const selector = selectorFromTarget(node.target);
      findings.push(
        rawFindingFromDom({
          checkId,
          kind: asReview ? "warning" : "violation",
          severity: heuristic
            ? HEURISTIC_RUNTIME_DOWNGRADE.severity
            : kind === "warning"
              ? reviewSeverity(severityFromImpact(violation.impact))
              : severityFromImpact(violation.impact),
          confidence: asReview ? "medium" : confidence,
          reason: `${violation.help} ${violation.description}`.trim(),
          url: page.url,
          selector,
          snippet: htmlSnippet(node.html),
          elementLabel:
            node.elementLabel ?? describeAxeElement(node.html, selector),
          context: node.failureSummary,
          analyzerId: "axe",
          analyzerRuleId: violation.id,
          analyzerVersion: axeCorePackageVersion(),
        }),
      );
    }
  }
  return findings;
}

export function findingsFromAxePages(
  pages: ReadonlyArray<RuntimeScanPageResult>,
): RawFinding[] {
  const findings: RawFinding[] = [];
  for (const page of pages) {
    const pageFindings: RawFinding[] = [
      ...findingsFromAxeHits(page, page.violations, "violation", "high"),
    ];
    if (page.incomplete) {
      pageFindings.push(
        ...findingsFromAxeHits(page, page.incomplete, "warning", "medium"),
      );
    }
    if (page.customFindings) {
      pageFindings.push(...page.customFindings);
    }
    if (page.htmlValidateFindings) {
      pageFindings.push(...page.htmlValidateFindings);
    }
    findings.push(...dedupeRuntimeFindings(pageFindings));
  }
  return findings;
}

export function siteLevelFindingsFromPages(
  pages: ReadonlyArray<RuntimeScanPageResult>,
): RawFinding[] {
  const snapshots = pages
    .map((page) => page.snapshot)
    .filter(
      (snapshot): snapshot is RuntimePageSnapshot => snapshot !== undefined,
    );
  return runSiteLevelChecks(snapshots);
}

export function runtimeRoutesFor(project: {
  runtimeBaseUrl?: string;
  runtimeRoutes?: string[];
}): string[] {
  if (!project.runtimeBaseUrl?.trim()) return [];
  const routes = normalizeRoutes(project.runtimeRoutes ?? []);
  return routes.length > 0 ? routes : ["/"];
}

export function joinRuntimeUrl(baseUrl: string, route: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  if (route.startsWith("http://") || route.startsWith("https://")) return route;
  const path = route.startsWith("/") ? route : `/${route}`;
  return `${base}${path}`;
}

export interface PageCheckOutcome {
  checkId: string;
  outcome: "failed" | "review" | "passed";
  count: number;
}

export function pageCheckOutcomes(
  page: RuntimeScanPageResult,
): PageCheckOutcome[] {
  const checks = new Map<string, PageCheckOutcome>();
  for (const finding of findingsFromAxePages([page])) {
    const outcome = finding.kind === "violation" ? "failed" : "review";
    const seen = checks.get(finding.checkId);
    if (!seen) {
      checks.set(finding.checkId, {
        checkId: finding.checkId,
        outcome,
        count: 1,
      });
      continue;
    }
    seen.count += 1;
    if (outcome === "failed") seen.outcome = "failed";
  }
  const passed = new Map<string, number>();
  for (const rule of page.passes ?? []) {
    const checkId = checkIdForAxeRule(rule.id);
    if (!checkId || checks.has(checkId)) continue;
    passed.set(checkId, (passed.get(checkId) ?? 0) + rule.count);
  }
  return [
    ...checks.values(),
    ...[...passed].map(([checkId, count]) => ({
      checkId,
      outcome: "passed" as const,
      count,
    })),
  ];
}
