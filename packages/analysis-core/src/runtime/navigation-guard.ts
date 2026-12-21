import type { BrowserContext } from "playwright-core";

import { PublicError } from "../contract/public-error.ts";
import {
  allowRuntimeNavigation,
  createCachedDnsLookup,
  createRedirectHopGuard,
  type DnsLookup,
  TOO_MANY_REDIRECTS_MESSAGE,
  UNRESOLVED_RUNTIME_URL_MESSAGE,
} from "./url-safety.ts";

const MAX_SUBRESOURCE_REDIRECTS = 10;

export interface NavigationGuard {
  blockedReason(): string | null;
  reset(): void;
  assertPageAllowed(pageUrl: string): Promise<void>;
}

/** The DNS cache serves subresources only; pre-navigation and rebinding checks stay uncached on purpose. */
export async function installNavigationGuard(
  context: BrowserContext,
  lookup?: DnsLookup,
): Promise<NavigationGuard> {
  const navigationLookupOptions = { lookup: createCachedDnsLookup(lookup) };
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
    const isMainDocument =
      request.isNavigationRequest() && request.frame().parentFrame() === null;
    const decision = await allowRuntimeNavigation(
      request.url(),
      navigationLookupOptions,
    );
    if (!decision.ok) {
      // A third-party host that does not resolve is no SSRF risk: drop the request, keep auditing.
      if (
        !isMainDocument &&
        decision.message === UNRESOLVED_RUNTIME_URL_MESSAGE
      ) {
        await route.abort("namenotresolved");
        return;
      }
      blockedReason = decision.message;
      await route.abort("blockedbyclient");
      return;
    }
    if (isMainDocument) {
      await route.continue();
      return;
    }
    // Playwright reports only the first URL of a redirect, so subresources and
    // frames follow redirects here, one checked hop at a time.
    try {
      let url = request.url();
      let response = await route.fetch({ maxRedirects: 0 });
      for (let hops = 0; ; hops += 1) {
        const location = response.headers()["location"];
        if (response.status() < 300 || response.status() > 399 || !location) {
          break;
        }
        url = new URL(location, url).href;
        const hop = await allowRuntimeNavigation(url, navigationLookupOptions);
        if (!hop.ok && hop.message === UNRESOLVED_RUNTIME_URL_MESSAGE) {
          await route.abort("namenotresolved");
          return;
        }
        if (!hop.ok || hops >= MAX_SUBRESOURCE_REDIRECTS) {
          blockedReason = hop.ok ? TOO_MANY_REDIRECTS_MESSAGE : hop.message;
          await route.abort("blockedbyclient");
          return;
        }
        response = await route.fetch({ url, maxRedirects: 0 });
      }
      await route.fulfill({ response });
    } catch {
      await route.abort("failed").catch(() => undefined);
    }
  });

  return {
    blockedReason: () => blockedReason,
    assertPageAllowed: async (pageUrl) => {
      const decision = await allowRuntimeNavigation(
        pageUrl,
        navigationLookupOptions,
      );
      if (!decision.ok) throw new PublicError(decision.message);
    },
    reset: () => {
      blockedReason = null;
      hopGuard = createRedirectHopGuard();
    },
  };
}
