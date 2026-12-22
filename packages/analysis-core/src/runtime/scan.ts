import type { Page } from "playwright-core";

import { maxRuntimePages } from "../contract/assessment-limits.ts";
import { PublicError, publicMessage } from "../contract/public-error.ts";
import type { RawFinding } from "../types.ts";
import {
  aggregateApplicabilityObservations,
  applicabilityObservationsForPage,
} from "./applicability.ts";
import {
  axeForcedRuleResults,
  axeTargetSizeViolations,
  runAxeOnPage,
} from "./axe-page.ts";
import { closeTeardown, getBrowser } from "./browser.ts";
import { cssAnimationViolation } from "./custom-checks/css-animation.ts";
import {
  CSS_ANIMATION_PROBE_ID,
  findingsFromCustomViolations,
  runCustomRuntimeChecks,
  runThemeSensitiveCustomChecks,
} from "./custom-checks/index.ts";
import {
  checkIdsForFailedProbes,
  FORCED_AXE_PROBE_ID,
  HTML_VALIDATE_PROBE_ID,
  LINK_CHECK_PROBE_ID,
} from "./custom-checks/probe-checks.ts";
import { doctypeProblem } from "./doctype.ts";
import {
  type AxeViolationLike,
  findingsFromAxePages,
  joinRuntimeUrl,
  type PageCheckOutcome,
  pageCheckOutcomes,
  type RuntimePageFailure,
  runtimeRoutesFor,
  type RuntimeScanPageResult,
  type RuntimeScanResult,
  siteLevelFindingsFromPages,
} from "./findings.ts";
import { htmlValidateFindingsForPage } from "./html-validate-runtime.ts";
import { resolveIncompleteResults } from "./incomplete-resolver.ts";
import { installNavigationGuard } from "./navigation-guard.ts";
import {
  gotoForRuntimeAudit,
  runtimePageMatchesAuditedUrl,
} from "./runtime-navigation.ts";
import { classifyRuntimeScanError } from "./scan-error.ts";
import {
  brokenLinkFindingsForUrls,
  isLinkCrawlCheck,
  linkCrawlCovers,
} from "./site-level/link-check.ts";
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
  type DnsLookup,
  UNSAFE_RUNTIME_URL_MESSAGE,
} from "./url-safety.ts";
import {
  COARSE_POINTER_LABEL,
  emulateCoarsePointer,
  MOBILE_TARGET_SIZE_LABEL,
  MOBILE_VIEWPORT,
} from "./viewport-conditions.ts";

/** Route paths only: a URL can carry a preview token in its query. */
export type RuntimeProgressEvent =
  | {
      kind: "page";
      route: string;
      index: number;
      total: number;
      state: "started" | "done" | "failed";
      checks?: PageCheckOutcome[];
      /** Probes that threw: their checks have no verdict on this page. */
      skippedProbes?: number;
    }
  | { kind: "site" };

type ProgressListener = (event: RuntimeProgressEvent) => void;

function notify(
  listener: ProgressListener | undefined,
  event: RuntimeProgressEvent,
): void {
  try {
    listener?.(event);
  } catch (error) {
    console.warn(
      `[warning] progress listener failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export type RuntimePageScanner = (urls: ReadonlyArray<string>) => Promise<{
  pages: RuntimeScanPageResult[];
  pageFailures: RuntimePageFailure[];
}>;

function createPlaywrightAxeScanner(options?: {
  lookup?: DnsLookup;
  browserConditions?: ReadonlyArray<BrowserCondition>;
  onProgress?: ProgressListener;
  signal?: AbortSignal;
}): RuntimePageScanner {
  const lookupOptions = options?.lookup
    ? { lookup: options.lookup }
    : undefined;
  const conditions = options?.browserConditions ?? [];
  const signal = options?.signal;

  return async (urls) => {
    const browser = await getBrowser();
    const context = await browser.newContext({ serviceWorkers: "block" });
    const stageMs: Record<string, number> = {};
    async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
      const start = Date.now();
      try {
        return await fn();
      } finally {
        stageMs[label] = (stageMs[label] ?? 0) + Date.now() - start;
      }
    }
    const pages: RuntimeScanPageResult[] = [];
    const pageFailures: RuntimePageFailure[] = [];
    // Closing the context ends whatever the current page is waiting on.
    const onAbort = () => void context.close().catch(() => {});
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const guard = await installNavigationGuard(context, options?.lookup);
      for (const [index, url] of urls.entries()) {
        signal?.throwIfAborted();
        console.info(
          `[progress] runtime page ${index + 1}/${urls.length} started ${url.replace(/\?[^\s"'<>]*/g, "")}`,
        );
        const progress = {
          kind: "page" as const,
          route: scannedRouteOf(url) ?? "/",
          index: index + 1,
          total: urls.length,
        };
        notify(options?.onProgress, { ...progress, state: "started" });
        // A page never sinks its siblings; `page` stays null until one exists.
        let page: Page | null = null;
        try {
          guard.reset();
          const precheck = await allowRuntimeNavigation(url, lookupOptions);
          if (!precheck.ok) {
            throw new PublicError(precheck.message);
          }
          // Read on load, before the audit freezes motion (RGAA 13.8.1).
          const animationProbeFailures: string[] = [];
          let animationFindings: RawFinding[] = [];
          page = await context.newPage();
          const currentPage: Page = page;
          try {
            await gotoForRuntimeAudit(page, url, async (loaded) => {
              try {
                const animation = await cssAnimationViolation(loaded);
                animationFindings = findingsFromCustomViolations(
                  url,
                  animation ? [animation] : [],
                );
              } catch {
                animationProbeFailures.push(CSS_ANIMATION_PROBE_ID);
              }
            });
          } catch (error) {
            const blocked = await guard.blockedReason();
            if (blocked) throw new PublicError(blocked);
            throw error;
          }
          const blocked = await guard.blockedReason();
          if (blocked) {
            throw new PublicError(blocked);
          }
          await guard.assertPageAllowed(currentPage.url());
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
          const customFindings = [
            ...customChecks.findings,
            ...animationFindings,
          ];
          const otherStart = Date.now();
          const snapshot = await capturePageSnapshot(currentPage, url);
          const applicabilityObservations =
            await applicabilityObservationsForPage(currentPage, url);
          const doctypeFacts = await currentPage.evaluate(() => ({
            present: document.doctype !== null,
            name: document.doctype?.name ?? "",
            publicId: document.doctype?.publicId ?? "",
            systemId: document.doctype?.systemId ?? "",
            compatMode: document.compatMode,
          }));
          const hasDoctype = doctypeFacts.present;
          if (!snapshot.sitemapHref) {
            applicabilityObservations.push({
              checkId: "sitemap-links",
              fact: "No link to a sitemap page on the audited route.",
              url,
            });
          }
          const invalidDoctype = doctypeProblem(doctypeFacts);
          let htmlValidateFindings: RawFinding[] = [];
          let pageHtmlValidateRan = false;
          try {
            htmlValidateFindings = await htmlValidateFindingsForPage(
              currentPage,
              url,
            );
            pageHtmlValidateRan = true;
          } catch (error) {
            // Loud: a silent skip turns RGAA 8.2/10.1 into `unable_to_verify` with no trace.
            console.warn(
              `[warning] html-validate skipped for ${url.replace(/\?[^\s"'<>]*/g, "")}: ${
                error instanceof Error ? error.message : String(error)
              }`.slice(0, 400),
            );
          }

          let violations =
            hasDoctype && invalidDoctype === null
              ? [...results.violations]
              : [
                  ...results.violations,
                  {
                    id: "html-has-doctype",
                    impact: "moderate",
                    description:
                      invalidDoctype ??
                      "The document does not declare a document type.",
                    help: "Each page must start with a valid doctype, before <html>, so browsers parse it in standards mode.",
                    nodes: [
                      {
                        html: "<html>",
                        target: ["html"],
                      },
                    ],
                  },
                ];

          const defaultTargetSize = await axeTargetSizeViolations(currentPage);
          const axeProbeFailures: string[] = [];
          let forcedAxe: Awaited<ReturnType<typeof axeForcedRuleResults>> = {
            violations: [],
            incomplete: [],
          };
          try {
            forcedAxe = await axeForcedRuleResults(currentPage);
          } catch {
            axeProbeFailures.push(FORCED_AXE_PROBE_ID);
          }
          violations = [
            ...violations,
            ...defaultTargetSize,
            ...forcedAxe.violations,
          ];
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

          const result: RuntimeScanPageResult = {
            url,
            loadedCleanly: true,
            finalUrl: currentPage.url(),
            violations: [...violations, ...conditionViolations],
            incomplete: [...results.incomplete, ...forcedAxe.incomplete],
            customFindings: [...customFindings, ...conditionCustomFindings],
            htmlValidateFindings,
            htmlValidateRan: pageHtmlValidateRan,
            passes: axeResults.passes,
            snapshot,
            applicabilityObservations,
            probeFailures: [
              ...customChecks.probeFailures,
              ...conditionProbeFailures,
              ...axeProbeFailures,
              ...(pageHtmlValidateRan ? [] : [HTML_VALIDATE_PROBE_ID]),
              ...animationProbeFailures,
            ],
          };
          pages.push(result);
          notify(options?.onProgress, {
            ...progress,
            state: "done",
            checks: pageCheckOutcomes(result),
            skippedProbes: result.probeFailures?.length ?? 0,
          });
        } catch (error) {
          signal?.throwIfAborted();
          // Contained per page; a total outage still fails through `pageFailures`, never a silent pass.
          const message =
            error instanceof Error ? error.message : String(error);
          pageFailures.push({ url, error: message });
          notify(options?.onProgress, { ...progress, state: "failed" });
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
      signal?.removeEventListener("abort", onAbort);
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
  onProgress?: ProgressListener;
  /** An abort throws the signal's reason instead of returning a partial result. */
  signal?: AbortSignal;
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
      onProgress: options.onProgress,
      signal: options.signal,
    });
  try {
    const scanStart = Date.now();
    const { pages, pageFailures } = await scanner(urls);
    options.signal?.throwIfAborted();
    const pagesMs = Date.now() - scanStart;
    // Total outage: surface the first failure so authority degrades to `unable_to_verify`.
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
    notify(options.onProgress, { kind: "site" });
    console.info(
      `[progress] runtime link check started urls=${urls.length} quota=${maxRuntimePages()}`,
    );
    const links =
      pages.length > 0
        ? await brokenLinkFindingsForUrls(urls, {
            lookup: options.lookup,
            recurse: true,
            maxUrls: maxRuntimePages(),
            snapshots: pages
              .map((page) => page.snapshot)
              .filter((snapshot) => snapshot !== undefined),
            signal: options.signal,
          }).catch((error: unknown) => {
            console.warn(
              `[warning] link check failed (${error instanceof Error ? error.name : "unknown"}); the rendered pages are kept`,
            );
            return null;
          })
        : null;
    options.signal?.throwIfAborted();
    const linkcheckMs = Date.now() - linkStart;
    const linkCheckRan = links !== null;
    const findings = [
      ...findingsFromAxePages(pages),
      ...(siteLevelChecksRan ? siteLevelFindingsFromPages(pages) : []),
      ...(links?.findings ?? []),
    ];
    const applicabilityFacts = aggregateApplicabilityObservations(pages);
    const probeFailures = [
      ...new Set([
        ...pages.flatMap((page) => page.probeFailures ?? []),
        ...(linkCheckRan ? [] : [LINK_CHECK_PROBE_ID]),
      ]),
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
      linkCrawl: links?.crawl,
      applicabilityFacts,
      probeFailures,
      pageFailures,
    };
  } catch (error) {
    options.signal?.throwIfAborted();
    // The only place the unclassified cause is visible; query strings stripped.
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

/** `present` fails closed when the page cannot be shown to render cleanly. */
export async function runtimeViolationVerification(
  finding: Pick<RawFinding, "checkId" | "location">,
  scanner?: RuntimePageScanner,
  options?: {
    browserConditions?: ReadonlyArray<BrowserCondition>;
    lookup?: DnsLookup;
  },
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

  const unmeasured = checkIdsForFailedProbes(
    pages.flatMap((candidate) => candidate.probeFailures ?? []),
  );
  if (unmeasured.has(finding.checkId)) {
    return { present: true, conclusive: false };
  }

  if (isLinkCrawlCheck(finding.checkId)) {
    return linkVerification(finding.location, pages, options?.lookup);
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

/** The page scan never reports links: re-crawl the page's own. */
async function linkVerification(
  location: Extract<RawFinding["location"], { kind: "dom" }>,
  pages: ReadonlyArray<RuntimeScanPageResult>,
  lookup?: DnsLookup,
): Promise<RuntimeViolationVerdict> {
  try {
    const { findings, crawl } = await brokenLinkFindingsForUrls(
      [location.url],
      {
        lookup,
        snapshots: pages
          .map((page) => page.snapshot)
          .filter((snapshot) => snapshot !== undefined),
      },
    );
    const present = findings.some(
      (candidate) =>
        candidate.location.kind === "dom" &&
        candidate.location.selector === location.selector &&
        runtimePageMatchesAuditedUrl(candidate.location.url, location.url),
    );
    if (present) return { present: true, conclusive: true };
    return linkCrawlCovers(crawl, location, true)
      ? { present: false, conclusive: true }
      : { present: true, conclusive: false };
  } catch {
    return { present: true, conclusive: false };
  }
}
