import type { RawFinding } from "../types.ts";
import type { AxeViolationLike } from "./findings.ts";

/** Only rules whose outcome can depend on the color scheme are re-run; the rest would only add noise. */

export type BrowserCondition = "dark" | "light" | "more-contrast";

export const DEFAULT_THEME_CONDITIONS: readonly BrowserCondition[] = [
  "dark",
  "light",
];

export function conditionLabel(condition: BrowserCondition): string {
  switch (condition) {
    case "dark":
      return "dark";
    case "light":
      return "light";
    case "more-contrast":
      return "prefers-contrast: more";
    default: {
      const _exhaustive: never = condition;
      throw new Error(`Unhandled browser condition: ${_exhaustive}`);
    }
  }
}

export function emulationForCondition(condition: BrowserCondition): {
  colorScheme?: "dark" | "light";
  contrast?: "more";
} {
  switch (condition) {
    case "dark":
      return { colorScheme: "dark" };
    case "light":
      return { colorScheme: "light" };
    case "more-contrast":
      return { contrast: "more" };
    default: {
      const _exhaustive: never = condition;
      throw new Error(`Unhandled browser condition: ${_exhaustive}`);
    }
  }
}

export const RESET_EMULATION: { colorScheme: null; contrast: null } = {
  colorScheme: null,
  contrast: null,
};

export const THEME_SENSITIVE_AXE_RULES: ReadonlySet<string> = new Set([
  "color-contrast",
  "color-contrast-enhanced",
  "link-in-text-block",
]);

function violationNodeKey(
  ruleId: string,
  target: ReadonlyArray<string> | undefined,
): string {
  return `${ruleId}::${target?.[0] || ""}`;
}

function findingKey(finding: RawFinding): string {
  const selector =
    finding.location.kind === "dom" ? finding.location.selector : "";
  return `${finding.checkId}::${selector}`;
}

function conditionSpecific<T>(
  baseline: ReadonlyArray<T>,
  condition: ReadonlyArray<T>,
  keys: (item: T) => ReadonlyArray<string>,
  project: (item: T, novelKeys: ReadonlySet<string>) => T | null,
): T[] {
  const baselineKeys = new Set(baseline.flatMap((item) => [...keys(item)]));
  const seen = new Set<string>();
  const specific: T[] = [];

  for (const item of condition) {
    const novel = new Set<string>();
    for (const key of keys(item)) {
      if (baselineKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      novel.add(key);
    }
    if (novel.size === 0) continue;
    const projected = project(item, novel);
    if (projected) specific.push(projected);
  }
  return specific;
}

/** Compared per node, so a multi-node baseline rule neither hides nor re-adds nodes axe reorders. */
export function conditionSpecificViolations(
  baseline: ReadonlyArray<AxeViolationLike>,
  condition: ReadonlyArray<AxeViolationLike>,
  conditionLabel: string,
): AxeViolationLike[] {
  return conditionSpecific(
    baseline,
    condition,
    (violation) =>
      violation.nodes.map((node) =>
        violationNodeKey(violation.id, node.target),
      ),
    (violation, novelKeys) => {
      const nodes = violation.nodes.filter((node) =>
        novelKeys.has(violationNodeKey(violation.id, node.target)),
      );
      if (nodes.length === 0) return null;
      return {
        ...violation,
        nodes,
        description: `[${conditionLabel} only] ${violation.description}`,
      };
    },
  );
}

export function conditionSpecificFindings(
  baseline: ReadonlyArray<RawFinding>,
  condition: ReadonlyArray<RawFinding>,
  conditionLabel: string,
): RawFinding[] {
  return conditionSpecific(
    baseline,
    condition,
    (finding) => [findingKey(finding)],
    (finding) => ({
      ...finding,
      reason: `[${conditionLabel} only] ${finding.reason}`,
    }),
  );
}
