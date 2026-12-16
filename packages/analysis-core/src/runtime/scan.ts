/**
 * Runtime orchestration: SSRF-safe navigation → axe + custom probes +
 * html-validate + link checks. Engine internals stay behind `scanRuntime`.
 */

import type { Page } from "playwright-core";

import { maxRuntimePages } from "../contract/assessment-limits.ts";
import { PublicError, publicMessage } from "../contract/public-error.ts";
import type { RawFinding } from "../types.ts";
import {
  aggregateApplicabilityObservations,
  applicabilityObservationsForPage,
} from "./applicability.ts";
import { axeTargetSizeViolations, runAxeOnPage } from "./axe-page.ts";
import { closeTeardown, getBrowser } from "./browser.ts";
import {
  runCustomRuntimeChecks,
  runThemeSensitiveCustomChecks,
} from "./custom-checks/index.ts";
import {
  type AxeViolationLike,
  findingsFromAxePages,
  joinRuntimeUrl,
  type RuntimePageFailure,
  runtimeRoutesFor,
  type RuntimeScanPageResult,
  type RuntimeScanResult,
  siteLevelFindingsFromPages,
} from "./findings.ts";
import { htmlValidateFindingsForPage } from "./html-validate-runtime.ts";
import { resolveIncompleteResults } from "./incomplete-resolver.ts";
import {
  gotoForRuntimeAudit,
  runtimePageMatchesAuditedUrl,
} from "./runtime-navigation.ts";
import { classifyRuntimeScanError } from "./scan-error.ts";
import { brokenLinkFindingsForUrls } from "./site-level/link-check.ts";
import { capturePageSnapshot } from "./site-level/snapshot.ts";
import {
  type BrowserCondition,
  conditionLabel,
  conditionSpecificFindings,
  conditionSpecificViolations,
  emulationForCondition,
  RESET_EMULATION,
  THEME_SENSITIVE_AXE_RULES,
} from "./theme-conditions.ts";
import {
  allowRuntimeNavigation,
  assertSafeRuntimeUrl,
  assertStableRuntimeDns,
  createCachedDnsLookup,
  createRedirectHopGuard,
  type DnsLookup,
  TOO_MANY_REDIRECTS_MESSAGE,
  UNSAFE_RUNTIME_URL_MESSAGE,
} from "./url-safety.ts";
import {
  COARSE_POINTER_LABEL,
  emulateCoarsePointer,
  MOBILE_TARGET_SIZE_LABEL,
  MOBILE_VIEWPORT,
} from "./viewport-conditions.ts";

export type RuntimePageScanner = (urls: ReadonlyArray<string>) => Promise<{
  pages: RuntimeScanPageResult[];
  pageFailures: RuntimePageFailure[];
}>;

/** Playwright + axe scanner with DNS/redirect SSRF checks on every request. */
function createPlaywrightAxeScanner(options?: {
  lookup?: DnsLookup;
  browserConditions?: ReadonlyArray<BrowserCondition>;
}): RuntimePageScanner {
  const lookupOptions = options?.lookup
    ? { lookup: options.lookup }
    : undefined;
  const conditions = options?.browserConditions ?? [];

  return async (urls) => {
    const browser = await getBrowser();
    const context = await browser.newContext();
    const stageMs: Record<string, number> = {};
    async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
      const start = Date.now();
      try {
        return await fn();
      } finally {
        stageMs[label] = (stageMs[label] ?? 0) + Date.now() - start;
      }
    }
    // Per-scan DNS cache for the subresource interceptor; the pre-navigation
    // and rebinding checks keep the uncached lookup on purpose.
    const navigationLookupOptions = {
      lookup: createCachedDnsLookup(options?.lookup),
    };
    const pages: RuntimeScanPageResult[] = [];
    const pageFailures: RuntimePageFailure[] = [];
    let blockedReason: string | null = null;
    let hopGuard = createRedirectHopGuard();

    await context.route("**/*", async (route) => {
      const request = route.request();
      try {
        hopGuard.countHop(request.resourceType());
      } catch (error) {
        blockedReason =
          error instanceof PublicError
            ? error.message
            : TOO_MANY_REDIRECTS_MESSAGE;
        await route.abort("blockedbyclient");
        return;
      }
      const decision = await allowRuntimeNavigation(
        request.url(),
        navigationLookupOptions,
      );
      if (!decision.ok) {
        blockedReason = decision.message;
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });

    try {
      for (const [index, url] of urls.entries()) {
        console.info(
          `[progress] runtime page ${index + 1}/${urls.length} started ${url.replace(/\?[^\s"'<>]*/g, "")}`,
        );
        // A page never sinks its siblings; `page` stays null until one exists.
        let page: Page | null = null;
        try {
          blockedReason = null;
          hopGuard = createRedirectHopGuard();
          // Re-check near navigation: narrows the rebinding window.
          const precheck = await allowRuntimeNavigation(url, lookupOptions);
          if (!precheck.ok) {
            throw new PublicError(precheck.message);
          }
          page = await context.newPage();
          const currentPage: Page = page;
          try {
            await assertStableRuntimeDns(url, lookupOptions);
            await gotoForRuntimeAudit(page, url);
          } catch (error) {
            if (blockedReason) throw new PublicError(blockedReason);
            throw error;
          }
          if (blockedReason) {
            throw new PublicError(blockedReason);
          }
          const axeResults = await timed("axe", () =>
            runAxeOnPage(currentPage),
          );
          const resolved = await timed("resolve", () =>
            resolveIncompleteResults(currentPage, axeResults.incomplete),
          );
          const results = {
            violations: [...axeResults.violations, ...resolved.confirmed],
            incomplete: resolved.incomplete,
          };
          // Measuring scrolled the page: reload so probes see it as a visitor does.
          if (resolved.touchedPage) {
            await timed("restore", () => gotoForRuntimeAudit(currentPage, url));
          }
          const customChecks = await timed("custom", () =>
            runCustomRuntimeChecks(currentPage, url),
          );
          const customFindings = customChecks.findings;
          const otherStart = Date.now();
          const snapshot = await capturePageSnapshot(currentPage, url);
          const applicabilityObservations =
            await applicabilityObservationsForPage(currentPage, url);
          const hasDoctype = await currentPage.evaluate(
            () => document.doctype !== null,
          );
          let htmlValidateFindings: RawFinding[] = [];
          let pageHtmlValidateRan = false;
          try {
            htmlValidateFindings = await htmlValidateFindingsForPage(
              currentPage,
              url,
            );
            pageHtmlValidateRan = true;
          } catch (error) {
            // Non-fatal, but loud: a silent skip turns RGAA 8.2/10.1 into
            // `unable_to_verify` with no trace.
            console.warn(
              `[warning] html-validate skipped for ${url.replace(/\?[^\s"'<>]*/g, "")}: ${
                error instanceof Error ? error.message : String(error)
              }`.slice(0, 400),
            );
          }

          let violations = hasDoctype
            ? [...results.violations]
            : [
                ...results.violations,
                {
                  id: "html-has-doctype",
                  impact: "moderate",
                  description: "The document does not declare a document type.",
                  help: "Each page must have a doctype so browsers parse it in standards mode.",
                  nodes: [
                    {
                      html: "<html>",
                      target: ["html"],
                    },
                  ],
                },
              ];

          const defaultTargetSize = await axeTargetSizeViolations(currentPage);
          violations = [...violations, ...defaultTargetSize];
          violations = await collectViewportAndPointerViolations(
            currentPage,
            violations,
          );

          const conditionsBefore = stageMs.conditions ?? 0;
          const {
            conditionViolations,
            conditionCustomFindings,
            conditionProbeFailures,
          } = await timed("conditions", () =>
            collectBrowserConditionFindings(
              currentPage,
              url,
              conditions,
              violations,
              customFindings,
            ),
          );
          stageMs.other =
            (stageMs.other ?? 0) +
            (Date.now() - otherStart) -
            ((stageMs.conditions ?? 0) - conditionsBefore);

          pages.push({
            url,
            loadedCleanly: true,
            finalUrl: currentPage.url(),
            violations: [...violations, ...conditionViolations],
            incomplete: results.incomplete,
            customFindings: [...customFindings, ...conditionCustomFindings],
            htmlValidateFindings,
            htmlValidateRan: pageHtmlValidateRan,
            snapshot,
            applicabilityObservations,
            probeFailures: [
              ...customChecks.probeFailures,
              ...conditionProbeFailures,
            ],
          });
        } catch (error) {
          // Contained per page: siblings keep their findings. A total outage
          // still fails through `pageFailures` below, never a silent pass.
          const message =
            error instanceof Error ? error.message : String(error);
          pageFailures.push({ url, error: message });
          console.warn(
            `[warning] runtime page failed, continuing with other pages: ${url.replace(/\?[^\s"'<>]*/g, "")}: ${message.slice(0, 300)}`,
          );
        } finally {
          console.info("[progress] runtime page close started");
          if (page) await closeTeardown("page", page.close());
          console.info("[progress] runtime page close finished");
        }
      }
    } finally {
      console.info("[progress] runtime context close started");
      await closeTeardown("context", context.close());
      console.info("[progress] runtime context close finished");
    }
    console.info(
      `[timing] runtime pages scanned=${pages.length} failed=${pageFailures.length} axe=${stageMs.axe ?? 0}ms custom=${stageMs.custom ?? 0}ms conditions=${stageMs.conditions ?? 0}ms other=${stageMs.other ?? 0}ms`,
    );
    return { pages, pageFailures };
  };
}

export interface ScanRuntimeOptions {
  runtimeBaseUrl?: string;
  runtimeRoutes?: string[];
  browserConditions?: ReadonlyArray<BrowserCondition>;
  scanner?: RuntimePageScanner;
  lookup?: DnsLookup;
}

/** Route path for coverage matching: query and hash dropped (preview tokens). */
function scannedRouteOf(url: string): string | null {
  try {
    const pathname = new URL(url).pathname.replace(/\/+$/, "");
    return pathname === "" ? "/" : pathname;
  } catch {
    return null;
  }
}

/** Audits configured routes; an unreachable URL yields empty findings + error. */
export async function scanRuntime(
  options: ScanRuntimeOptions,
): Promise<RuntimeScanResult> {
  const routes = runtimeRoutesFor(options);
  const base = options.runtimeBaseUrl?.trim();
  if (!base || routes.length === 0) {
    return { findings: [], pagesScanned: 0 };
  }
  const lookup = options.lookup ? { lookup: options.lookup } : undefined;

  try {
    await assertSafeRuntimeUrl(base, lookup);
  } catch (error) {
    return {
      findings: [],
      pagesScanned: 0,
      error: publicMessage(error, UNSAFE_RUNTIME_URL_MESSAGE),
    };
  }

  const urls = routes.map((route) => joinRuntimeUrl(base, route));
  for (const url of urls) {
    try {
      await assertSafeRuntimeUrl(url, lookup);
    } catch (error) {
      return {
        findings: [],
        pagesScanned: 0,
        error: publicMessage(error, UNSAFE_RUNTIME_URL_MESSAGE),
      };
    }
  }
  if (urls.length > maxRuntimePages()) {
    return {
      findings: [],
      pagesScanned: 0,
      error: `Runtime audit exceeds the ${maxRuntimePages()} page quota. Reduce configured routes or raise ASSESSMENT_MAX_RUNTIME_PAGES.`,
    };
  }
  const scanner =
    options.scanner ??
    createPlaywrightAxeScanner({
      lookup: options.lookup,
      browserConditions: options.browserConditions,
    });
  try {
    const scanStart = Date.now();
    const { pages, pageFailures } = await scanner(urls);
    const pagesMs = Date.now() - scanStart;
    // Total outage: surface the first failure so authority degrades to
    // `unable_to_verify` like a thrown scan.
    if (pages.length === 0 && pageFailures.length > 0) {
      const first = pageFailures[0] as RuntimePageFailure;
      return {
        findings: [],
        pagesScanned: 0,
        pageFailures,
        error: classifyRuntimeScanError(new Error(first.error)),
      };
    }
    const siteLevelChecksRan = pages.length >= 2;
    const htmlValidateRan = pages.some((page) => page.htmlValidateRan === true);
    const linkStart = Date.now();
    console.info(
      `[progress] runtime link check started urls=${urls.length} quota=${maxRuntimePages()}`,
    );
    const linkFindings =
      pages.length > 0
        ? await brokenLinkFindingsForUrls(urls, {
            lookup: options.lookup,
            recurse: true,
            maxUrls: maxRuntimePages(),
            snapshots: pages
              .map((page) => page.snapshot)
              .filter((snapshot) => snapshot !== undefined),
          })
        : [];
    const linkcheckMs = Date.now() - linkStart;
    const linkCheckRan = pages.length > 0;
    const findings = [
      ...findingsFromAxePages(pages),
      ...(siteLevelChecksRan ? siteLevelFindingsFromPages(pages) : []),
      ...linkFindings,
    ];
    const applicabilityFacts = aggregateApplicabilityObservations(pages);
    const probeFailures = [
      ...new Set(pages.flatMap((page) => page.probeFailures ?? [])),
    ];
    console.info(
      `[timing] runtime scan pages=${pages.length} pagesMs=${pagesMs} linkcheckMs=${linkcheckMs} totalMs=${Date.now() - scanStart}`,
    );
    return {
      findings,
      pagesScanned: pages.length,
      scannedRoutes: pages
        .map((page) => scannedRouteOf(page.url))
        .filter((route): route is string => route !== null),
      siteLevelChecksRan,
      htmlValidateRan,
      linkCheckRan,
      applicabilityFacts,
      probeFailures,
      pageFailures,
    };
  } catch (error) {
    // The only place the unclassified cause is visible: callers get the safe
    // classification and the job does not fail. Query strings stripped.
    const raw = error instanceof Error ? error.message : String(error);
    // Keep the raw markers: the next generic failure names where it died.
    const stage =
      /browserType\.launch|browserType\.newPage|addScriptTag|page\.evaluate|page\.goto/.test(
        raw,
      )
        ? raw.match(
            /browserType\.launch|browserType\.newPage|addScriptTag|page\.evaluate|page\.goto/,
          )?.[0]
        : "unknown";
    console.warn(
      `[warning] runtime scan failed (${error instanceof Error ? error.name : "unknown"}, stage ${stage}): ${raw.replace(/\?[^\s"'<>]*/g, "")}`,
    );
    return {
      findings: [],
      pagesScanned: 0,
      error: classifyRuntimeScanError(error),
    };
  }
}

async function collectViewportAndPointerViolations(
  page: Page,
  baseViolations: AxeViolationLike[],
): Promise<AxeViolationLike[]> {
  let violations = [...baseViolations];
  const defaultViewport = page.viewportSize();
  await page.setViewportSize(MOBILE_VIEWPORT);
  try {
    violations = [
      ...violations,
      ...conditionSpecificViolations(
        violations,
        await axeTargetSizeViolations(page),
        MOBILE_TARGET_SIZE_LABEL,
      ),
    ];
  } finally {
    if (defaultViewport) {
      await page.setViewportSize(defaultViewport);
    }
  }

  const coarseTargetSize = await emulateCoarsePointer(page, () =>
    axeTargetSizeViolations(page),
  );
  return [
    ...violations,
    ...conditionSpecificViolations(
      violations,
      coarseTargetSize,
      COARSE_POINTER_LABEL,
    ),
  ];
}

async function collectBrowserConditionFindings(
  page: Page,
  url: string,
  conditions: ReadonlyArray<BrowserCondition>,
  baseViolations: AxeViolationLike[],
  baseCustomFindings: RawFinding[],
): Promise<{
  conditionViolations: AxeViolationLike[];
  conditionCustomFindings: RawFinding[];
  conditionProbeFailures: string[];
}> {
  const conditionViolations: AxeViolationLike[] = [];
  const conditionCustomFindings: RawFinding[] = [];
  const conditionProbeFailures: string[] = [];
  for (const condition of conditions) {
    await page.emulateMedia(emulationForCondition(condition));
    try {
      const axeResult = await runAxeOnPage(page, {
        runOnly: [...THEME_SENSITIVE_AXE_RULES],
      });
      const themeAxe = axeResult.violations.filter((v) =>
        THEME_SENSITIVE_AXE_RULES.has(v.id),
      );
      const themeCustom = await runThemeSensitiveCustomChecks(page, url);
      const label = conditionLabel(condition);
      conditionViolations.push(
        ...conditionSpecificViolations(baseViolations, themeAxe, label),
      );
      conditionCustomFindings.push(
        ...conditionSpecificFindings(
          baseCustomFindings,
          themeCustom.findings,
          label,
        ),
      );
      conditionProbeFailures.push(...themeCustom.probeFailures);
    } finally {
      await page.emulateMedia(RESET_EMULATION);
    }
  }
  return {
    conditionViolations,
    conditionCustomFindings,
    conditionProbeFailures,
  };
}

/** Fail-closed re-check: an unrenderable page never counts as "verified". */
export interface RuntimeViolationVerdict {
  present: boolean;
  conclusive: boolean;
}

/**
 * `present` fails closed when the page cannot be shown to render cleanly;
 * `conclusive` separates "seen" from "could not check".
 */
export async function runtimeViolationVerification(
  finding: Pick<RawFinding, "checkId" | "location">,
  scanner?: RuntimePageScanner,
  options?: { browserConditions?: ReadonlyArray<BrowserCondition> },
): Promise<RuntimeViolationVerdict> {
  if (finding.location.kind !== "dom") {
    throw new PublicError(
      "Runtime verification requires a finding with a DOM location.",
    );
  }
  // Same conditions as detection: a dark-mode-only defect is invisible otherwise.
  const pageScanner =
    scanner ??
    createPlaywrightAxeScanner({
      browserConditions: options?.browserConditions ?? [],
    });
  const url = finding.location.url;
  const selector = finding.location.selector;
  const snippet = finding.location.snippet;

  let pages: RuntimeScanPageResult[];
  try {
    await assertSafeRuntimeUrl(url);
    ({ pages } = await pageScanner([url]));
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    console.warn(
      `[warning] runtime re-verify failed (fail closed): ${raw.replace(/\?[^\s"'<>]*/g, "")}`,
    );
    return { present: true, conclusive: false };
  }
  if (pages.length === 0) return { present: true, conclusive: false };
  if (pages.some((candidate) => candidate.loadedCleanly !== true)) {
    return { present: true, conclusive: false };
  }
  if (
    pages.some(
      (candidate) =>
        !runtimePageMatchesAuditedUrl(candidate.finalUrl ?? candidate.url, url),
    )
  ) {
    return { present: true, conclusive: false };
  }

  const raw = findingsFromAxePages(pages);
  const present = raw.some(
    (candidate) =>
      candidate.checkId === finding.checkId &&
      candidate.location.kind === "dom" &&
      (candidate.location.selector === selector ||
        candidate.location.snippet === snippet),
  );
  return { present, conclusive: true };
}
