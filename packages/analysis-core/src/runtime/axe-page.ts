import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { Frame, Page } from "playwright-core";

import { PublicError } from "../contract/public-error.ts";
import { type AxeViolationLike } from "./findings.ts";
import { TARGET_SIZE_AXE_RULE } from "./viewport-conditions.ts";

/** A frame still loading must not hold the audit. */
const FRAME_INJECT_TIMEOUT_MS = 5_000;

interface AxeRun {
  violations: AxeViolationLike[];
  incomplete: AxeViolationLike[];
  passes: Array<{ id: string; count: number }>;
}

/** Not axe-core's `source` string: Next/webpack rewrites `typeof module` in it (`module is not defined`). */
export function resolveAxeMinJsPath(): string {
  const require = createRequire(path.join(process.cwd(), "package.json"));
  return require.resolve("axe-core/axe.min.js");
}

export async function axeTargetSizeViolations(
  page: Page,
): Promise<AxeViolationLike[]> {
  const axe = await runAxeOnPage(page, { runOnly: [TARGET_SIZE_AXE_RULE] });
  return axe.violations;
}

/** Experimental in axe 4.14: a default run skips them. */
export const FORCED_AXE_RULES = [
  "css-orientation-lock",
  "td-has-header",
  "table-fake-caption",
] as const;

/** Every rule an audit needs, in one run: axe leaves these out unless asked. */
export function runFullAxeOnPage(page: Page): Promise<AxeRun> {
  return runAxeOnPage(page, {
    enable: [
      TARGET_SIZE_AXE_RULE,
      "color-contrast-enhanced",
      ...FORCED_AXE_RULES,
    ],
  });
}

let axeSource: string | undefined;

function readAxeSource(): string {
  return (axeSource ??= readFileSync(resolveAxeMinJsPath(), "utf8"));
}

async function axePresentOnPage(page: Page | Frame): Promise<boolean> {
  return page.evaluate(
    () =>
      typeof (window as { axe?: { run?: unknown } }).axe?.run === "function",
  );
}

async function ensureAxeOnPage(page: Page): Promise<void> {
  if (await axePresentOnPage(page)) return;
  // Evaluated, not added as a <script>: CSP governs only DOM-inserted scripts,
  // so the site's policy stays enforced (no `bypassCSP`).
  await page.evaluate(readAxeSource());
  if (!(await axePresentOnPage(page))) {
    throw new PublicError(
      "Could not initialize the accessibility engine on the audited page.",
    );
  }
  await addAxeToOwnFrames(page);
}

/**
 * axe reads a frame only when it runs inside it too. Frames of other sites are left out, so axe
 * reports them as not tested and they reach review.
 */
async function addAxeToOwnFrames(page: Page): Promise<void> {
  const origin = await page.evaluate(() => window.origin);
  const frames = page.frames().filter((frame) => frame !== page.mainFrame());
  await Promise.all(
    frames.map(async (frame) => {
      const inject = async () => {
        if ((await frame.evaluate(() => window.origin)) !== origin) return;
        if (!(await axePresentOnPage(frame))) {
          await frame.evaluate(readAxeSource());
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        inject().catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, FRAME_INJECT_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timer);
    }),
  );
}

/** Not `@axe-core/playwright`: see `resolveAxeMinJsPath`. */
export async function runAxeOnPage(
  page: Page,
  options: {
    runOnly?: ReadonlyArray<string>;
    enable?: ReadonlyArray<string>;
  } = {},
): Promise<AxeRun> {
  await ensureAxeOnPage(page);
  return page.evaluate(
    async ({ runOnly, enable }) => {
      const { axe } = window as unknown as {
        axe: {
          run: (
            context: Document,
            options: object,
          ) => Promise<{
            violations: AxeViolationLike[];
            incomplete?: AxeViolationLike[];
            passes?: Array<{ id: string; nodes: unknown[] }>;
          }>;
        };
      };
      // A banner measured mid-fade reports colors no visitor reads.
      const still = new CSSStyleSheet();
      still.replaceSync(
        "*,*::before,*::after{transition:none!important;animation-delay:0s!important;animation-duration:0s!important}",
      );
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
      try {
        const run = await axe.run(document, {
          iframes: true,
          ...(runOnly ? { runOnly: { type: "rule", values: runOnly } } : {}),
          ...(enable
            ? {
                rules: Object.fromEntries(
                  enable.map((id) => [id, { enabled: true }]),
                ),
              }
            : {}),
        });
        return {
          violations: run.violations,
          incomplete: run.incomplete ?? [],
          passes: (run.passes ?? []).map((rule) => ({
            id: rule.id,
            count: rule.nodes.length,
          })),
        };
      } finally {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
          (sheet) => sheet !== still,
        );
      }
    },
    {
      runOnly: options.runOnly && [...options.runOnly],
      enable: options.enable && [...options.enable],
    },
  );
}
