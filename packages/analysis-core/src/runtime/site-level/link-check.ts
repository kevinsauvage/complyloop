import domain from "node:domain";

import { maxRuntimePages } from "../../contract/assessment-limits.ts";
import type { FindingLocation } from "../../contract/finding-types.ts";
import type { Confidence, Severity } from "../../contract/statuses.ts";
import type { RawFinding } from "../../types.ts";
import { guardProxyUrl } from "../guard-proxy.ts";
import { assertSafeRuntimeUrl, type DnsLookup } from "../url-safety.ts";
import type { RuntimePageSnapshot } from "./types.ts";

const SKIP_LINK_SCHEMES = /^(mailto:|tel:|javascript:|data:)/i;

/** Linkinator aborts a hanging request only when `timeout` is set. */
const LINK_REQUEST_TIMEOUT_MS = 15_000;

/** Linkinator's default of 100 concurrent requests bursts a small preview deployment. */
const LINK_CHECK_CONCURRENCY = 10;

function isSameOrigin(base: URL, target: string): boolean {
  try {
    const resolved = new URL(target, base.href);
    return resolved.origin === base.origin;
  } catch {
    return false;
  }
}

function snippetForLink(url: string, displayText?: string): string {
  const label = displayText?.trim();
  if (label) {
    const text = label.length > 80 ? `${label.slice(0, 77)}…` : label;
    return `<a href="${url}">${text}</a>`;
  }
  return `<a href="${url}">`;
}

function brokenLinkFinding(
  pageUrl: string,
  linkUrl: string,
  status: number | undefined,
  displayText: string | undefined,
  confidence: Confidence,
  reasonSuffix?: string,
): RawFinding {
  const statusLabel =
    status !== undefined ? `HTTP ${status}` : "unreachable destination";
  const severity: Severity =
    status !== undefined && status >= 500 ? "critical" : "serious";
  return {
    checkId: "broken-link",
    kind: "violation",
    severity,
    confidence,
    reason: `Link destination failed (${statusLabel}${reasonSuffix ? `; ${reasonSuffix}` : ""}): ${linkUrl}`,
    location: {
      kind: "dom",
      url: pageUrl,
      selector: `a[href="${linkUrl.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`,
      snippet: snippetForLink(linkUrl, displayText),
      context: statusLabel,
    },
    fix: null,
    analyzerId: "linkinator",
  };
}

export interface BrokenLinkCheckOptions {
  lookup?: DnsLookup;
  recurse?: boolean;
  maxUrls?: number;
  snapshots?: ReadonlyArray<RuntimePageSnapshot>;
  signal?: AbortSignal;
}

function fragmentFindingsFromSnapshots(
  snapshots: ReadonlyArray<RuntimePageSnapshot>,
): RawFinding[] {
  const findings: RawFinding[] = [];
  const seen = new Set<string>();

  for (const snapshot of snapshots) {
    const idSet = new Set(snapshot.elementIds);
    for (const link of snapshot.fragmentLinks) {
      const hashIndex = link.href.indexOf("#");
      if (hashIndex === -1) continue;
      let fragmentId: string;
      try {
        fragmentId = decodeURIComponent(link.href.slice(hashIndex + 1));
      } catch {
        // Malformed percent-escape (e.g. href="#%zz"): skip the link, never the audit.
        continue;
      }
      if (!fragmentId) continue;

      try {
        const resolved = new URL(link.href, snapshot.url);
        if (
          resolved.origin + resolved.pathname !==
          new URL(snapshot.url).origin + new URL(snapshot.url).pathname
        ) {
          continue;
        }
      } catch {
        continue;
      }

      if (idSet.has(fragmentId)) continue;

      const dedupeKey = `${snapshot.url}::${link.href}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      findings.push(
        brokenLinkFinding(
          snapshot.url,
          link.href,
          undefined,
          link.label,
          "high",
          "fragment target missing on page",
        ),
      );
    }
  }

  return findings;
}

export function sitemapPageUrls(
  snapshots: ReadonlyArray<RuntimePageSnapshot>,
): string[] {
  const urls = new Set<string>();
  for (const snapshot of snapshots) {
    if (!snapshot.sitemapHref) continue;
    try {
      const base = new URL(snapshot.url);
      const resolved = new URL(snapshot.sitemapHref, base);
      if (resolved.origin !== base.origin) continue;
      resolved.hash = "";
      urls.add(resolved.href);
    } catch {
      continue;
    }
  }
  return [...urls];
}

export function sitemapLinkFindings(
  linkFindings: ReadonlyArray<RawFinding>,
  sitemapUrls: ReadonlyArray<string>,
): RawFinding[] {
  const sitemaps = new Set(sitemapUrls);
  return linkFindings
    .filter(
      (finding) =>
        finding.checkId === "broken-link" &&
        finding.location.kind === "dom" &&
        sitemaps.has(finding.location.url.replace(/#.*$/, "")),
    )
    .map((finding) => ({ ...finding, checkId: "sitemap-links" }));
}

/** These findings sit on crawled pages, which can lie outside the audited routes. */
export function isLinkCrawlCheck(checkId: string): boolean {
  return checkId === "broken-link" || checkId === "sitemap-links";
}

/** What a crawl actually checked, as origin-less keys: preview origins change on every deploy. */
export interface LinkCrawl {
  /** The quota or an unreachable page cut the crawl short: pages behind it may exist. */
  truncated: boolean;
  /** Pages requested, whatever they answered. */
  visited: ReadonlySet<string>;
  /** Pages that answered. */
  reached: ReadonlySet<string>;
  skippedByQuota: ReadonlySet<string>;
}

function crawlKey(url: string): string | null {
  try {
    const { pathname, search } = new URL(url);
    return `${pathname.replace(/\/+$/, "") || "/"}${search}`;
  } catch {
    return null;
  }
}

/**
 * Whether the absence of this link finding proves it is fixed. Links inside a page are read from
 * the rendered page, not from the crawl, so they need `pageRendered`.
 */
export function linkCrawlCovers(
  crawl: LinkCrawl,
  location: Extract<FindingLocation, { kind: "dom" }>,
  pageRendered: boolean,
): boolean {
  const href = /^a\[href="(.*)"\]$/.exec(location.selector)?.[1];
  const target = href?.replace(/\\(["\\])/g, "$1");
  const page = crawlKey(location.url);
  if (target === undefined || page === null) return false;
  const link = crawlKey(target);
  if (link === null) return pageRendered;
  return (
    crawl.reached.has(link) ||
    (crawl.reached.has(page) && !crawl.skippedByQuota.has(link))
  );
}

/** True when nothing audited leads to the finding's page any more. */
export function linkCrawlLeftPage(
  crawl: LinkCrawl,
  location: Extract<FindingLocation, { kind: "dom" }>,
): boolean {
  const page = crawlKey(location.url);
  return !crawl.truncated && page !== null && !crawl.visited.has(page);
}

const PROXY_ENV = ["https_proxy", "no_proxy"] as const;
let proxiedCrawls = 0;
let savedProxyEnv: Array<string | undefined> = [];

/**
 * A body shorter than its content-length makes linkinator emit an error nobody listens to: it would
 * end the process and leave the crawl pending. A domain turns it into a rejection.
 */
export function containStrayErrors<T>(run: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const scope = domain.create();
    scope.on("error", reject);
    scope.run(() => {
      run().then(resolve, reject);
    });
  });
}

/** Linkinator takes a proxy from the environment only. Counted: two jobs can crawl at once. */
async function throughGuardProxy<T>(crawl: () => Promise<T>): Promise<T> {
  const url = await guardProxyUrl();
  if (proxiedCrawls++ === 0) {
    savedProxyEnv = PROXY_ENV.map((key) => process.env[key]);
    process.env.https_proxy = url;
    process.env.no_proxy = "";
  }
  // Not in a `finally`: linkinator reads the proxy on every request, and a crawl that failed can
  // still be running. It must stay behind the proxy.
  const result = await containStrayErrors(crawl);
  if (--proxiedCrawls === 0) {
    PROXY_ENV.forEach((key, index) => {
      const saved = savedProxyEnv[index];
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
  }
  return result;
}

/** External, unsafe and non-http(s) targets are skipped (SSRF policy). */
export async function brokenLinkFindingsForUrls(
  urls: ReadonlyArray<string>,
  options?: BrokenLinkCheckOptions,
): Promise<{ findings: RawFinding[]; crawl: LinkCrawl }> {
  const lookupOptions = options?.lookup
    ? { lookup: options.lookup }
    : undefined;
  const findings: RawFinding[] = [];
  const seen = new Set<string>();
  const maxUrls = options?.maxUrls ?? maxRuntimePages();
  // `linksToSkip` sees every URL before it is queued, so counting here caps a recursive crawl.
  let acceptedUrls = 0;
  let truncated = false;
  const visited = new Set<string>();
  const reached = new Set<string>();
  const skippedByQuota = new Set<string>();
  const note = (set: Set<string>, url: string): void => {
    const key = crawlKey(url);
    if (key !== null) set.add(key);
  };
  const { check, LinkState } = await import("linkinator");

  if (options?.snapshots && options.snapshots.length > 0) {
    findings.push(...fragmentFindingsFromSnapshots(options.snapshots));
  }

  const sitemapUrls = sitemapPageUrls(options?.snapshots ?? []);
  // Sitemap pages go first so the quota can never skip them (RGAA 12.3.2).
  const seeds = [
    ...sitemapUrls,
    ...urls.filter((url) => !sitemapUrls.includes(url)),
  ];
  for (const pageUrl of seeds) {
    options?.signal?.throwIfAborted();
    if (acceptedUrls >= maxUrls) {
      truncated = true;
      break;
    }
    acceptedUrls += 1;
    note(visited, pageUrl);

    await assertSafeRuntimeUrl(pageUrl, lookupOptions);
    const pageOrigin = new URL(pageUrl);
    console.info(
      `[progress] link crawl started seed=${pageUrl.replace(/\?[^\s"'<>]*/g, "")} quota=${maxUrls}`,
    );

    const result = await throughGuardProxy(() =>
      check({
        path: pageUrl,
        recurse: options?.recurse ?? false,
        timeout: LINK_REQUEST_TIMEOUT_MS,
        concurrency: LINK_CHECK_CONCURRENCY,
        linksToSkip: async (linkUrl) => {
          if (options?.signal?.aborted) return true;
          if (SKIP_LINK_SCHEMES.test(linkUrl.trim())) return true;
          if (linkUrl.trim().startsWith("#")) return true;
          try {
            const resolved = new URL(linkUrl, pageOrigin.href);
            if (
              resolved.protocol !== "http:" &&
              resolved.protocol !== "https:"
            ) {
              return true;
            }
            if (!isSameOrigin(pageOrigin, resolved.href)) return true;
            // Quota reached mid-crawl: skip everything else. Approximate by
            // design (in-flight requests finish), never unbounded.
            if (acceptedUrls >= maxUrls) {
              truncated = true;
              note(skippedByQuota, resolved.href);
              return true;
            }
            await assertSafeRuntimeUrl(resolved.href, lookupOptions);
            acceptedUrls += 1;
            note(visited, resolved.href);
            return false;
          } catch {
            return true;
          }
        },
      }),
    );

    for (const link of result.links) {
      if (link.state === LinkState.OK) note(reached, link.url);
      if (link.state !== LinkState.BROKEN) continue;
      if (link.status === undefined || link.status >= 500) truncated = true;
      if (!link.parent) continue;
      if (!isSameOrigin(pageOrigin, link.url)) continue;

      const dedupeKey = `${link.parent}::${link.url}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const confidence: Confidence =
        link.status !== undefined && link.status >= 400 && link.status < 500
          ? "high"
          : "medium";

      findings.push(
        brokenLinkFinding(
          link.parent,
          link.url,
          link.status,
          link.displayText,
          confidence,
        ),
      );
    }
  }

  return {
    findings: [...findings, ...sitemapLinkFindings(findings, sitemapUrls)],
    crawl: { truncated, visited, reached, skippedByQuota },
  };
}
