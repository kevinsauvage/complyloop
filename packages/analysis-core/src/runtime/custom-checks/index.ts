import type { Page } from "playwright-core";

import {
  HEURISTIC_RUNTIME_DOWNGRADE,
  isAdvisoryCheck,
  isHeuristicCheck,
} from "../../check-authority.ts";
import type { RawFinding } from "../../types.ts";
import { htmlSnippet, selectorFromTarget } from "../dom-location.ts";
import { blockWriteRequests } from "../navigation-guard.ts";
import { rawFindingFromDom } from "../raw-finding-from-dom.ts";
import { gotoForRuntimeAudit } from "../runtime-navigation.ts";
import { accessibleAuthEnhancedViolation } from "./accessible-auth-enhanced.ts";
import { silenceSockets } from "./block-writes.ts";
import { captchaAlternativeViolation } from "./captcha-alternative.ts";
import { cssOffUnderstandableViolation } from "./css-off-understandable.ts";
import { dialogFocusViolations } from "./dialog-focus.ts";
import { dirValueViolations } from "./dir-value.ts";
import { errorPreventionViolation } from "./error-prevention.ts";
import { focusCustomViolations } from "./focus.ts";
import { formErrorSubmitViolation } from "./form-error-submit.ts";
import { hoverContentViolation } from "./hover-content.ts";
import { layoutTableLinearizationViolation } from "./layout-table-linearization.ts";
import { liveRegionUpdatesViolation } from "./live-region-updates.ts";
import { mediaIdentificationViolation } from "./media-identification.ts";
import { mediaKeyboardViolation } from "./media-keyboard.ts";
import { nonTextContrastViolation } from "./non-text-contrast.ts";
import { reducedMotionViolation } from "./reduced-motion.ts";
import { reflowViolation } from "./reflow.ts";
import {
  REVIEW_MEASUREMENT_PROBES,
  REVIEW_VIEWPORT_PROBES,
} from "./review-probes.ts";
import { supplementaryContentKeyboardViolation } from "./supplementary-content-keyboard.ts";
import { tableHeaderOrientationViolation } from "./table-header-orientation.ts";
import { targetSizeEnhancedViolation } from "./target-size-enhanced.ts";
import { textSpacingRuntimeViolation } from "./text-spacing-runtime.ts";
import type { CustomViolation, PartialResult } from "./types.ts";
import { verticalReflowViolation } from "./vertical-reflow.ts";
import { widgetKeyboardViolations } from "./widget-keyboard.ts";

export const CSS_ANIMATION_PROBE_ID = "css-animation";

export function findingsFromCustomViolations(
  pageUrl: string,
  violations: ReadonlyArray<CustomViolation>,
): RawFinding[] {
  const findings: RawFinding[] = [];
  for (const violation of violations) {
    // Advisory = probe coverage, not a defect: never fails a requirement, never counts as a pass.
    const downgrade = violation.advisory
      ? {
          kind: "warning" as const,
          severity: "minor" as const,
          confidence: "high" as const,
        }
      : isHeuristicCheck(violation.id) || isAdvisoryCheck(violation.id)
        ? HEURISTIC_RUNTIME_DOWNGRADE
        : undefined;
    for (const node of violation.nodes) {
      findings.push(
        rawFindingFromDom({
          checkId: violation.id,
          kind: downgrade?.kind ?? "violation",
          severity: downgrade?.severity ?? violation.impact,
          confidence: downgrade?.confidence ?? "high",
          reason: `${violation.help} ${violation.description}`.trim(),
          url: pageUrl,
          selector: selectorFromTarget(node.target),
          snippet: htmlSnippet(node.html),
          elementLabel: node.elementLabel,
          context: node.failureSummary,
          analyzerId: "playwright-custom",
          analyzerRuleId: violation.id,
        }),
      );
    }
  }
  return findings;
}

export interface CustomChecksResult {
  findings: RawFinding[];
  /** A flaky probe must not abort the runtime pass; its failure is recorded here. */
  probeFailures: string[];
}

type ProbeResult = CustomViolation | CustomViolation[] | PartialResult | null;

interface GuardedProbe {
  id: string;
  run: (page: Page) => Promise<ProbeResult>;
}

/** A hung evaluate is recorded in `probeFailures` instead of stalling the whole pass. */
const PROBE_TIMEOUT_MS = 60_000;

async function runProbe(
  failures: string[],
  probeId: string,
  probe: () => Promise<ProbeResult>,
): Promise<CustomViolation[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      probe(),
      new Promise<ProbeResult>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`probe timed out: ${probeId}`)),
          PROBE_TIMEOUT_MS,
        );
      }),
    ]);
    if (result == null) return [];
    if ("untested" in result) {
      if (result.untested) failures.push(probeId);
      return result.violation ? [result.violation] : [];
    }
    return Array.isArray(result) ? result : [result];
  } catch {
    failures.push(probeId);
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Each probe starts from blur + top + neutral pointer: concurrent probes measured each other's state. */
async function quiescePageForProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement) el.blur();
    window.scrollTo(0, 0);
  });
  await page.mouse.move(0, 0);
}

/** Measurement probes — sequential with a quiesce step, never concurrent. */
const MEASUREMENT_PROBES: readonly GuardedProbe[] = [
  {
    id: "text-spacing-runtime",
    run: (page) => textSpacingRuntimeViolation(page),
  },
  { id: "non-text-contrast", run: (page) => nonTextContrastViolation(page) },
  { id: "media-keyboard", run: (page) => mediaKeyboardViolation(page) },
  {
    id: "layout-table-linearization",
    run: (page) => layoutTableLinearizationViolation(page),
  },
  { id: "error-prevention", run: (page) => errorPreventionViolation(page) },
  {
    id: "captcha-alternative",
    run: (page) => captchaAlternativeViolation(page),
  },
  {
    id: "accessible-auth-enhanced",
    run: (page) => accessibleAuthEnhancedViolation(page),
  },
  {
    id: "media-identification",
    run: (page) => mediaIdentificationViolation(page),
  },
  {
    id: "supplementary-content-keyboard",
    run: (page) => supplementaryContentKeyboardViolation(page),
  },
  { id: "dir-value", run: (page) => dirValueViolations(page) },
  {
    id: "table-header-orientation",
    run: (page) => tableHeaderOrientationViolation(page),
  },
  ...REVIEW_MEASUREMENT_PROBES,
];

/** These mutate DOM state: run sequentially, then reload before the viewport probes. */
const INTERACTION_PROBES: readonly GuardedProbe[] = [
  { id: "focus", run: (page) => focusCustomViolations(page) },
  { id: "dialog-focus", run: (page) => dialogFocusViolations(page) },
  { id: "widget-keyboard", run: (page) => widgetKeyboardViolations(page) },
  {
    id: "css-off-understandable",
    run: (page) => cssOffUnderstandableViolation(page),
  },
  { id: "form-error-submit", run: (page) => formErrorSubmitViolation(page) },
  {
    id: "live-region-updates",
    run: (page) => liveRegionUpdatesViolation(page),
  },
  { id: "hover-content", run: (page) => hoverContentViolation(page) },
];

const VIEWPORT_PROBES: readonly GuardedProbe[] = [
  { id: "reduced-motion", run: (page) => reducedMotionViolation(page) },
  { id: "reflow", run: (page) => reflowViolation(page) },
  {
    id: "vertical-reflow",
    run: (page) => verticalReflowViolation(page),
  },
  {
    id: "target-size-enhanced",
    run: (page) => targetSizeEnhancedViolation(page),
  },
  ...REVIEW_VIEWPORT_PROBES,
];

/** Writes stay blocked until the page the probes clicked in is gone. */
async function restorePageAfterMutatingProbes(
  page: Page,
  url: string,
  allowWrites: () => void,
): Promise<void> {
  await page.goto("about:blank");
  allowWrites();
  await gotoForRuntimeAudit(page, url);
}

export const RUNTIME_PROBE_IDS: readonly string[] = [
  ...MEASUREMENT_PROBES,
  ...INTERACTION_PROBES,
  ...VIEWPORT_PROBES,
  { id: CSS_ANIMATION_PROBE_ID },
].map((probe) => probe.id);

async function collectCustomViolations(
  page: Page,
): Promise<{ violations: CustomViolation[]; probeFailures: string[] }> {
  const probeFailures: string[] = [];
  const run = async (probe: GuardedProbe): Promise<CustomViolation[]> => {
    await quiescePageForProbe(page);
    // The last started-but-unfinished probe names the stall when a run dies.
    console.info(`[progress] runtime probe ${probe.id} started`);
    const start = Date.now();
    try {
      return await runProbe(probeFailures, probe.id, () => probe.run(page));
    } finally {
      console.info(
        `[progress] runtime probe ${probe.id} finished ms=${Date.now() - start}`,
      );
    }
  };

  const measured: CustomViolation[][] = [];
  for (const probe of MEASUREMENT_PROBES) {
    measured.push(await run(probe));
  }

  const violations: CustomViolation[] = [];
  const url = page.url();
  const allowRequests = blockWriteRequests(page.context());
  const allowSockets = await silenceSockets(page);
  const allowWrites = () => {
    allowRequests();
    allowSockets();
  };
  try {
    for (const probe of INTERACTION_PROBES) {
      violations.push(...(await run(probe)));
    }
    await restorePageAfterMutatingProbes(page, url, allowWrites);
  } finally {
    allowWrites();
  }
  for (const probe of VIEWPORT_PROBES) {
    violations.push(...(await run(probe)));
  }

  violations.push(...measured.flat());

  return { violations, probeFailures };
}

export async function runCustomRuntimeChecks(
  page: Page,
  pageUrl: string,
): Promise<CustomChecksResult> {
  const { violations, probeFailures } = await collectCustomViolations(page);
  return {
    findings: findingsFromCustomViolations(pageUrl, violations),
    probeFailures,
  };
}

/** Only checks whose outcome can change under color-scheme emulation. */
export async function runThemeSensitiveCustomChecks(
  page: Page,
  pageUrl: string,
): Promise<CustomChecksResult> {
  const probeFailures: string[] = [];
  const theme: CustomViolation[] = [
    ...(await runProbe(probeFailures, "focus", async () => {
      await quiescePageForProbe(page);
      return focusCustomViolations(page);
    })),
    ...(await runProbe(probeFailures, "non-text-contrast", async () => {
      await quiescePageForProbe(page);
      return nonTextContrastViolation(page);
    })),
  ];
  return {
    findings: findingsFromCustomViolations(pageUrl, theme),
    probeFailures,
  };
}
