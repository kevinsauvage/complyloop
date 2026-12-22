import type { ReviewPackKind } from "../catalog/rgaa/review-criteria.ts";
import type { ReviewPackItem } from "../contract/ai-review.ts";
import { maxRuntimePages } from "../contract/assessment-limits.ts";
import { PublicError, publicMessage } from "../contract/public-error.ts";
import { closeTeardown, getBrowser } from "./browser.ts";
import { joinRuntimeUrl, runtimeRoutesFor } from "./findings.ts";
import { installNavigationGuard } from "./navigation-guard.ts";
import {
  extractReviewPackItems,
  MAX_ITEMS_PER_PAGE,
  screenshotReviewItem,
} from "./review-pack.ts";
import { gotoForRuntimeAudit } from "./runtime-navigation.ts";
import { capturePageSnapshot } from "./site-level/snapshot.ts";
import {
  allowRuntimeNavigation,
  assertSafeRuntimeUrl,
  type DnsLookup,
  UNSAFE_RUNTIME_URL_MESSAGE,
} from "./url-safety.ts";

const MAX_PACK_ITEMS = 60;

export interface ReviewCaptureInput {
  runtimeBaseUrl?: string;
  runtimeRoutes?: string[];
  kind: ReviewPackKind;
  withImages?: boolean;
  lookup?: DnsLookup;
  signal?: AbortSignal;
}

const MAX_IMAGES = 12;
const CAPTURE_BUDGET_MS = 5 * 60_000;
const MAX_IMAGE_BYTES = 400_000;

export interface ReviewCaptureResult {
  items: ReviewPackItem[];
  /** Held in memory for one model call, never stored. */
  images: Map<string, Uint8Array>;
  pagesVisited: number;
  failures: Array<{ url: string; error: string }>;
  truncated: boolean;
}

/** Same SSRF and redirect guards as an audit; page content is data only, never acted on. */
export async function captureReviewPack(
  input: ReviewCaptureInput,
): Promise<ReviewCaptureResult> {
  const base = input.runtimeBaseUrl?.trim();
  const routes = runtimeRoutesFor(input);
  if (!base || routes.length === 0) {
    throw new PublicError("Set a live site URL to review this requirement.");
  }
  const lookup = input.lookup ? { lookup: input.lookup } : undefined;
  const urls = routes.map((route) => joinRuntimeUrl(base, route));
  if (urls.length > maxRuntimePages()) {
    throw new PublicError(
      `Review exceeds the ${maxRuntimePages()} page quota. Reduce configured routes.`,
    );
  }
  try {
    await assertSafeRuntimeUrl(base, lookup);
    for (const url of urls) await assertSafeRuntimeUrl(url, lookup);
  } catch (error) {
    throw new PublicError(publicMessage(error, UNSAFE_RUNTIME_URL_MESSAGE));
  }

  const browser = await getBrowser();
  const context = await browser.newContext({ serviceWorkers: "block" });
  const guard = await installNavigationGuard(context, input.lookup);
  const items: ReviewPackItem[] = [];
  const failures: ReviewCaptureResult["failures"] = [];
  let pagesVisited = 0;
  const sitemapUrls = new Set<string>();
  const shots = new Map<ReviewPackItem, Uint8Array>();
  const seen = new Set<string>();
  const deadline = Date.now() + CAPTURE_BUDGET_MS;
  let dropped = 0;
  let pagesLeftOut = false;
  let pageLimitReached = false;

  async function visit(
    url: string,
    run: (page: import("playwright-core").Page) => Promise<void>,
  ): Promise<void> {
    input.signal?.throwIfAborted();
    let page: import("playwright-core").Page | null = null;
    try {
      if (Date.now() > deadline) {
        throw new PublicError("The capture time budget ran out.");
      }
      guard.reset();
      const precheck = await allowRuntimeNavigation(url, lookup);
      if (!precheck.ok) throw new PublicError(precheck.message);
      page = await context.newPage();
      try {
        await gotoForRuntimeAudit(page, url);
      } catch (error) {
        const blocked = await guard.blockedReason();
        if (blocked) throw new PublicError(blocked);
        throw error;
      }
      const blocked = await guard.blockedReason();
      if (blocked) throw new PublicError(blocked);
      await guard.assertPageAllowed(page.url());
      await run(page);
      pagesVisited += 1;
    } catch (error) {
      failures.push({
        url,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (page) await closeTeardown("page", page.close());
    }
  }

  try {
    for (const url of urls) {
      if (items.length >= MAX_PACK_ITEMS) {
        pagesLeftOut = true;
        break;
      }
      await visit(url, async (page) => {
        if (input.kind === "sitemap") {
          const snapshot = await capturePageSnapshot(page, url);
          if (snapshot.sitemapHref) {
            const resolved = new URL(snapshot.sitemapHref, url);
            if (resolved.origin === new URL(url).origin) {
              resolved.hash = "";
              sitemapUrls.add(resolved.href);
            }
          }
          return;
        }
        const found = await extractReviewPackItems(page, input.kind);
        if (found.length >= MAX_ITEMS_PER_PAGE) pageLimitReached = true;
        for (const [index, item] of found.entries()) {
          const key = `${item.selector}\n${JSON.stringify(item.fields)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (items.length >= MAX_PACK_ITEMS) {
            dropped += 1;
            continue;
          }
          items.push(item);
          if (input.withImages && shots.size < MAX_IMAGES) {
            const bytes = await screenshotReviewItem(
              page,
              index,
              MAX_IMAGE_BYTES,
            );
            if (bytes) shots.set(item, bytes);
          }
        }
      });
    }
    for (const url of sitemapUrls) {
      if (items.length >= MAX_PACK_ITEMS) {
        pagesLeftOut = true;
        break;
      }
      await visit(url, async (page) => {
        const found = await extractReviewPackItems(page, "sitemap");
        if (found.length >= MAX_ITEMS_PER_PAGE) pageLimitReached = true;
        items.push(...found);
      });
    }
  } finally {
    await closeTeardown("context", context.close());
  }

  const kept = items.slice(0, MAX_PACK_ITEMS);
  const images = new Map<string, Uint8Array>();
  for (const [index, item] of kept.entries()) {
    item.id = `i${index + 1}`;
    const shot = shots.get(item);
    if (shot) images.set(item.id, shot);
  }
  return {
    items: kept,
    images,
    pagesVisited,
    failures,
    truncated:
      pagesLeftOut ||
      pageLimitReached ||
      dropped > 0 ||
      items.length > MAX_PACK_ITEMS,
  };
}
