import {
  isCompositionSensitiveCheck,
  isPackageTwinSourceCheck,
  isRuntimeOnlyCheck,
} from "./check-authority.ts";
import {
  ANALYZER_META,
  type AnalyzerContribution,
  type AnalyzerId,
} from "./contract/finding-types.ts";
import { normalizeSnippetKey } from "./runtime/dom-location.ts";
import type { RawFinding } from "./types.ts";

export interface RuntimeFileCoverage {
  fullyCovered: boolean;
  coveredFiles: ReadonlySet<string>;
}

/**
 * Unknown coverage keeps AST findings: a false `passed` is worse than a duplicate.
 * Otherwise only findings in files the audit rendered are dropped.
 */
export function filterAstFindingsForAuthority(
  astFindings: ReadonlyArray<RawFinding>,
  runtimeRan: boolean,
  coverage?: RuntimeFileCoverage | null,
): RawFinding[] {
  if (!runtimeRan) return [...astFindings];
  const supersededByRuntime = (finding: RawFinding): boolean =>
    isCompositionSensitiveCheck(finding.checkId) ||
    isRuntimeOnlyCheck(finding.checkId) ||
    isPackageTwinSourceCheck(finding.checkId);
  if (!coverage) return [...astFindings];
  if (coverage.fullyCovered) {
    return astFindings.filter((finding) => !supersededByRuntime(finding));
  }
  return astFindings.filter((finding) => {
    if (!supersededByRuntime(finding)) return true;
    return !(
      finding.location.kind === "source" &&
      coverage.coveredFiles.has(finding.location.filePath)
    );
  });
}

export function mergeRawFindings(
  astFindings: RawFinding[],
  runtimeFindings: RawFinding[],
  runtimeRan: boolean,
  coverage?: RuntimeFileCoverage | null,
): RawFinding[] {
  const filteredAst = filterAstFindingsForAuthority(
    astFindings,
    runtimeRan,
    coverage,
  ).map((finding) => ({
    ...finding,
    analyzerId: finding.analyzerId ?? ("ast" as const),
  }));
  return [...filteredAst, ...runtimeFindings];
}

function analyzerPriority(id: AnalyzerId): number {
  return ANALYZER_META[id].priority;
}

function effectiveAnalyzerId(finding: RawFinding): AnalyzerId {
  if (finding.analyzerId) return finding.analyzerId;
  return "ast";
}

function runtimeFindingLocationKey(finding: RawFinding): string | null {
  const location = finding.location;
  if (location.kind === "site") return null;
  if (location.kind === "dom") {
    // Identical markup can share a snippet, so the selector is part of node identity.
    const selector =
      location.selector && location.selector !== "(unknown)"
        ? normalizeSnippetKey(location.selector)
        : "";
    return `${location.url}::${finding.checkId}::${selector}::${normalizeSnippetKey(location.snippet)}`;
  }
  return null;
}

function contributionKey(entry: AnalyzerContribution): string {
  return `${entry.analyzerId}::${entry.analyzerRuleId ?? ""}`;
}

function contributionFromFinding(finding: RawFinding): AnalyzerContribution {
  return {
    analyzerId: effectiveAnalyzerId(finding),
    ...(finding.analyzerRuleId
      ? { analyzerRuleId: finding.analyzerRuleId }
      : {}),
    ...(finding.analyzerVersion
      ? { analyzerVersion: finding.analyzerVersion }
      : {}),
  };
}

function mergeContributors(
  winner: RawFinding,
  loser: RawFinding,
): AnalyzerContribution[] {
  const merged = new Map<string, AnalyzerContribution>();
  for (const entry of winner.contributingAnalyzers ?? []) {
    merged.set(contributionKey(entry), entry);
  }
  for (const entry of loser.contributingAnalyzers ?? []) {
    merged.set(contributionKey(entry), entry);
  }

  const loserPrimary = contributionFromFinding(loser);
  const winnerPrimary = contributionFromFinding(winner);
  if (contributionKey(loserPrimary) !== contributionKey(winnerPrimary)) {
    merged.set(contributionKey(loserPrimary), loserPrimary);
  }

  return [...merged.values()];
}

/** Priority: axe > html-validate > playwright-custom; site-level findings never merge with DOM ones. */
export function dedupeRuntimeFindings(
  findings: ReadonlyArray<RawFinding>,
): RawFinding[] {
  const passthrough: RawFinding[] = [];
  const groups = new Map<string, RawFinding[]>();

  for (const finding of findings) {
    const key = runtimeFindingLocationKey(finding);
    if (!key) {
      passthrough.push(finding);
      continue;
    }
    const bucket = groups.get(key) ?? [];
    bucket.push(finding);
    groups.set(key, bucket);
  }

  const deduped: RawFinding[] = [...passthrough];
  for (const group of groups.values()) {
    if (group.length === 1) {
      deduped.push(group[0]!);
      continue;
    }

    let winner = group[0]!;
    for (let index = 1; index < group.length; index += 1) {
      const candidate = group[index]!;
      const winnerPriority = analyzerPriority(effectiveAnalyzerId(winner));
      const candidatePriority = analyzerPriority(
        effectiveAnalyzerId(candidate),
      );
      if (candidatePriority < winnerPriority) {
        winner = {
          ...candidate,
          contributingAnalyzers: mergeContributors(candidate, winner),
        };
      } else {
        winner = {
          ...winner,
          contributingAnalyzers: mergeContributors(winner, candidate),
        };
      }
    }
    deduped.push(winner);
  }

  return deduped;
}
