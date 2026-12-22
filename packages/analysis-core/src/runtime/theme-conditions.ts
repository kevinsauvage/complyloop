import type { Page } from "playwright-core";

import type { RawFinding } from "../types.ts";
import { selectorFromTarget } from "./dom-location.ts";
import type { AxeViolationLike } from "./findings.ts";

export type BrowserCondition = "dark" | "more-contrast";

/** A page loads in the light theme, so that one is the baseline. */
export const DEFAULT_THEME_CONDITIONS: readonly BrowserCondition[] = ["dark"];

export function conditionLabel(condition: BrowserCondition): string {
  switch (condition) {
    case "dark":
      return "dark";
    case "more-contrast":
      return "prefers-contrast: more";
    default: {
      const _exhaustive: never = condition;
      throw new Error(`Unhandled browser condition: ${_exhaustive}`);
    }
  }
}

export function emulationForCondition(condition: BrowserCondition): {
  colorScheme?: "dark";
  contrast?: "more";
} {
  switch (condition) {
    case "dark":
      return { colorScheme: "dark" };
    case "more-contrast":
      return { contrast: "more" };
    default: {
      const _exhaustive: never = condition;
      throw new Error(`Unhandled browser condition: ${_exhaustive}`);
    }
  }
}

const SCRIPTED_THEME_SETTLE_MS = 250;

export const RESET_EMULATION: { colorScheme: null; contrast: null } = {
  colorScheme: null,
  contrast: null,
};

/** CSS that asks for the theme, or a stylesheet that cannot be read and might. */
function mayAskForTheme(): boolean {
  const THEME =
    /prefers-color-scheme|light-dark\(|color-scheme:\s*(?:only\s+)?(?:light\s+dark|dark\s+light)/;
  const asks = (sheet: CSSStyleSheet | null): boolean => {
    if (!sheet) return false;
    if (THEME.test(sheet.media.mediaText)) return true;
    try {
      return [...sheet.cssRules].some(
        (rule) =>
          THEME.test(rule.cssText) ||
          (rule instanceof CSSImportRule && asks(rule.styleSheet)),
      );
    } catch {
      return true;
    }
  };
  const inRoot = (root: Document | ShadowRoot): boolean =>
    [...root.styleSheets, ...root.adoptedStyleSheets].some(asks) ||
    [...root.querySelectorAll("*")].some(
      (el) => el.shadowRoot !== null && inRoot(el.shadowRoot),
    );
  return (
    document.querySelector(
      'meta[name="color-scheme"][content*="dark"], [media*="prefers-color-scheme"]',
    ) !== null || inRoot(document)
  );
}

/** Catches a theme set by a script, which no stylesheet reveals. */
function pageColors(): string {
  const roots: Array<Document | ShadowRoot> = [document];
  let hash = 0;
  const add = (text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
    }
  };
  let count = 0;
  for (const root of roots) {
    for (const el of root.querySelectorAll("*")) {
      count += 1;
      if (el.shadowRoot) roots.push(el.shadowRoot);
      for (const { name, value } of el.attributes) add(`${name}=${value}`);
      const style = getComputedStyle(el);
      add(
        [
          style.color,
          style.backgroundColor,
          style.backgroundImage,
          style.borderColor,
          style.outlineColor,
          style.boxShadow,
          style.fill,
          style.stroke,
        ].join(),
      );
    }
  }
  return `${count}:${hash}`;
}

/** Applies the condition; false when the page looks the same, so there is nothing to audit again. */
export async function applyCondition(
  page: Page,
  condition: BrowserCondition,
): Promise<boolean> {
  const emulation = emulationForCondition(condition);
  if (condition !== "dark" || (await page.evaluate(mayAskForTheme))) {
    await page.emulateMedia(emulation);
    return true;
  }
  const before = await page.evaluate(pageColors);
  await page.emulateMedia(emulation);
  await page.waitForTimeout(SCRIPTED_THEME_SETTLE_MS);
  return (await page.evaluate(pageColors)) !== before;
}

export const THEME_SENSITIVE_AXE_RULES: ReadonlySet<string> = new Set([
  "color-contrast",
  "color-contrast-enhanced",
  "link-in-text-block",
]);

function violationNodeKey(
  ruleId: string,
  target: ReadonlyArray<string> | undefined,
): string {
  return `${ruleId}::${selectorFromTarget(target ?? [])}`;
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
