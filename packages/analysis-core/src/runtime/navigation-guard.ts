import type { BrowserContext, Request } from "playwright-core";

import { PublicError } from "../contract/public-error.ts";
import {
  allowRuntimeNavigation,
  createCachedDnsLookup,
  type DnsLookup,
  UNRESOLVED_RUNTIME_URL_MESSAGE,
} from "./url-safety.ts";

export interface NavigationGuard {
  /** Why this page must not be audited, refusals by the proxy included: routes never see redirects. */
  blockedReason(): Promise<string | null>;
  reset(): void;
  assertPageAllowed(pageUrl: string): Promise<void>;
}

export const INCOMPLETE_PAGE_MESSAGE =
  "A stylesheet or script of the live page could not be loaded, so the page was not audited.";

const CONNECTION_FAILURE =
  /ERR_(TUNNEL_CONNECTION_FAILED|EMPTY_RESPONSE|CONNECTION_\w+|TIMED_OUT)/;

const readOnlyContexts = new WeakSet<BrowserContext>();

/**
 * Refuses every request that could change the audited site until the returned function is called.
 * Enforced by the guard's own route: a second route raced with it ("Route is already handled!").
 */
export function blockWriteRequests(context: BrowserContext): () => void {
  readOnlyContexts.add(context);
  return () => void readOnlyContexts.delete(context);
}

/** Early refusals with a readable reason. The proxy enforces the same rules on every connection. */
export async function installNavigationGuard(
  context: BrowserContext,
  lookup?: DnsLookup,
): Promise<NavigationGuard> {
  const navigationLookupOptions = { lookup: createCachedDnsLookup(lookup) };
  let blockedReason: string | null = null;
  /** Subresources whose connection failed; a refused redirect target looks the same. */
  let failed: Request[] = [];

  let mainUrl: string | null = null;
  const isMainDocument = (request: Request): boolean =>
    request.isNavigationRequest() && request.frame().parentFrame() === null;

  context.on("request", (request) => {
    if (isMainDocument(request)) mainUrl = request.url();
  });
  context.on("requestfailed", (request) => {
    if (CONNECTION_FAILURE.test(request.failure()?.errorText ?? "")) {
      failed.push(request);
    }
  });

  await context.route("**/*", async (route) => {
    const request = route.request();
    if (
      readOnlyContexts.has(context) &&
      !/^(GET|HEAD|OPTIONS)$/i.test(request.method())
    ) {
      await route.abort("blockedbyclient");
      return;
    }
    const decision = await allowRuntimeNavigation(
      request.url(),
      navigationLookupOptions,
    );
    if (!decision.ok) {
      // A third-party host that does not resolve is no SSRF risk: drop the request, keep auditing.
      if (
        !isMainDocument(request) &&
        decision.message === UNRESOLVED_RUNTIME_URL_MESSAGE
      ) {
        await route.abort("namenotresolved");
        return;
      }
      blockedReason = decision.message;
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  return {
    blockedReason: async () => {
      if (blockedReason !== null) return blockedReason;
      const urls = failed.map((request) => request.url());
      if (mainUrl !== null) urls.push(mainUrl);
      for (const url of urls) {
        const decision = await allowRuntimeNavigation(
          url,
          navigationLookupOptions,
        );
        if (
          !decision.ok &&
          (url === mainUrl ||
            decision.message !== UNRESOLVED_RUNTIME_URL_MESSAGE)
        ) {
          return decision.message;
        }
      }
      // An unstyled or script-less page would pass checks the real one fails.
      const incomplete = failed.some(
        (request) =>
          ["stylesheet", "script"].includes(request.resourceType()) &&
          mainUrl !== null &&
          new URL(request.url()).origin === new URL(mainUrl).origin,
      );
      return incomplete ? INCOMPLETE_PAGE_MESSAGE : null;
    },
    assertPageAllowed: async (pageUrl) => {
      const decision = await allowRuntimeNavigation(
        pageUrl,
        navigationLookupOptions,
      );
      if (!decision.ok) throw new PublicError(decision.message);
    },
    reset: () => {
      blockedReason = null;
      mainUrl = null;
      failed = [];
    },
  };
}
