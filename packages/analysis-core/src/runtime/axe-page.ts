import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { Page } from "playwright-core";

import { PublicError } from "../contract/public-error.ts";
import { type AxeViolationLike } from "./findings.ts";
import { TARGET_SIZE_AXE_RULE } from "./viewport-conditions.ts";

/** Not axe-core's `source` string: Next/webpack rewrites `typeof module` in it (`module is not defined`). */
export function resolveAxeMinJsPath(): string {
  const require = createRequire(path.join(process.cwd(), "package.json"));
  return require.resolve("axe-core/axe.min.js");
}

export async function axeTargetSizeViolations(
  page: Page,
): Promise<AxeViolationLike[]> {
  const axe = await runAxeOnPage(page, { runOnly: [TARGET_SIZE_AXE_RULE] });
  return axe.violations.filter((v) => v.id === TARGET_SIZE_AXE_RULE);
}

/** Experimental in axe 4.14: skipped by a default run, so they are run on their own. */
export const FORCED_AXE_RULES = [
  "css-orientation-lock",
  "td-has-header",
  "table-fake-caption",
] as const;

/** Violations and incompletes: a rule that could not read the page must reach review, not pass. */
export async function axeForcedRuleResults(
  page: Page,
): Promise<{ violations: AxeViolationLike[]; incomplete: AxeViolationLike[] }> {
  const axe = await runAxeOnPage(page, { runOnly: FORCED_AXE_RULES });
  const forced = (v: AxeViolationLike) =>
    (FORCED_AXE_RULES as readonly string[]).includes(v.id);
  return {
    violations: axe.violations.filter(forced),
    incomplete: axe.incomplete.filter(forced),
  };
}

async function axePresentOnPage(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      typeof (window as { axe?: { run?: unknown } }).axe?.run === "function",
  );
}

async function ensureAxeOnPage(page: Page): Promise<void> {
  if (await axePresentOnPage(page)) return;
  // Evaluated, not added as a <script>: CSP governs only DOM-inserted scripts,
  // so the site's policy stays enforced (no `bypassCSP`).
  await page.evaluate(readFileSync(resolveAxeMinJsPath(), "utf8"));
  if (!(await axePresentOnPage(page))) {
    throw new PublicError(
      "Could not initialize the accessibility engine on the audited page.",
    );
  }
}

/** Not `@axe-core/playwright`: see `resolveAxeMinJsPath`. */
export async function runAxeOnPage(
  page: Page,
  options?: { runOnly?: ReadonlyArray<string> },
): Promise<{
  violations: AxeViolationLike[];
  incomplete: AxeViolationLike[];
  passes: Array<{ id: string; count: number }>;
}> {
  await ensureAxeOnPage(page);
  // A banner measured mid-fade reports colors no visitor reads.
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      "*,*::before,*::after{transition:none!important;animation-delay:0s!important;animation-duration:0s!important}",
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  const runOnly = options?.runOnly;
  const results = await page.evaluate(
    async (
      rules,
    ): Promise<{
      violations: AxeViolationLike[];
      incomplete?: AxeViolationLike[];
      passes: Array<{ id: string; count: number }>;
    }> => {
      const axe = (
        window as unknown as {
          axe: {
            run: (
              context: Document,
              options: {
                iframes: boolean;
                runOnly?: { type: "rule"; values: string[] };
              },
            ) => Promise<{
              violations: AxeViolationLike[];
              incomplete?: AxeViolationLike[];
              passes?: Array<{ id: string; nodes: unknown[] }>;
            }>;
          };
        }
      ).axe;
      const run = await axe.run(document, {
        iframes: true,
        ...(rules && rules.length > 0
          ? { runOnly: { type: "rule", values: [...rules] } }
          : {}),
      });
      return {
        violations: run.violations,
        incomplete: run.incomplete,
        passes: (run.passes ?? []).map((rule) => ({
          id: rule.id,
          count: rule.nodes.length,
        })),
      };
    },
    runOnly ? [...runOnly] : undefined,
  );
  await page.evaluate(() => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1);
  });

  return {
    violations: results.violations,
    incomplete: results.incomplete ?? [],
    passes: results.passes,
  };
}
