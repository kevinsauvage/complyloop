/** Not `ssrf-guard/node`: it loads undici 8, which Next SSR evaluates on any page importing assessment actions. */

import dns from "node:dns/promises";
import net from "node:net";

import {
  type BlockedHostnamePolicy,
  isPublicHostname,
  validateResolvedAddresses,
} from "ssrf-guard";

import { PublicError, publicMessage } from "../contract/public-error.ts";

export const UNRESOLVED_RUNTIME_URL_MESSAGE =
  "Runtime audit URL could not be resolved.";

export const UNSAFE_RUNTIME_URL_MESSAGE =
  "Runtime audit URL cannot target localhost, private, or metadata hosts.";

export const UNSAFE_RUNTIME_PORT_MESSAGE =
  "Runtime audit URL must use port 80 or 443 (or the scheme default).";

export const TOO_MANY_REDIRECTS_MESSAGE =
  "Runtime audit stopped: too many redirects while loading the page.";

export const DNS_REBIND_MESSAGE =
  "Runtime audit stopped: the preview host resolved to different addresses between checks.";

const EXTRA_BLOCKED_HOSTNAMES: BlockedHostnamePolicy = {
  exact: ["metadata.google.internal", "metadata.goog", "metadata"],
  suffixes: [".internal"],
};

const ALLOWED_PORTS = new Set(["80", "443"]);

const MAX_RUNTIME_REDIRECT_HOPS = 10;

export type DnsLookup = (
  hostname: string,
) => Promise<ReadonlyArray<{ address: string; family: number }>>;

const nodeDnsLookup: DnsLookup = (hostname) =>
  dns.lookup(hostname, { all: true });

/** Per scan, so rebinding checks that deliberately re-resolve can still use an uncached lookup. */
export function createCachedDnsLookup(base?: DnsLookup): DnsLookup {
  const resolve = base ?? nodeDnsLookup;
  const cache = new Map<
    string,
    Promise<ReadonlyArray<{ address: string; family: number }>>
  >();
  return (hostname) => {
    let pending = cache.get(hostname);
    if (!pending) {
      pending = resolve(hostname);
      cache.set(hostname, pending);
    }
    return pending;
  };
}

function parseHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new PublicError("Enter a valid http(s) live site URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PublicError("Runtime audit URL must be http or https.");
  }
  if (parsed.username || parsed.password) {
    throw new PublicError("Runtime audit URL must not include credentials.");
  }
  return parsed;
}

function assertPublicHostname(hostname: string): void {
  if (
    !isPublicHostname(hostname, { blockedHostnames: EXTRA_BLOCKED_HOSTNAMES })
  ) {
    throw new PublicError(UNSAFE_RUNTIME_URL_MESSAGE);
  }
}

function assertAllowedPort(parsed: URL): void {
  if (!parsed.port) return;
  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new PublicError(UNSAFE_RUNTIME_PORT_MESSAGE);
  }
}

export async function assertSafeRuntimeUrl(
  raw: string,
  options?: { lookup?: DnsLookup },
): Promise<string> {
  return (await resolveSafeRuntimeUrl(raw, options)).href;
}

interface ResolvedRuntimeUrl {
  href: string;
  records: ReadonlyArray<{ address: string; family: number }>;
}

async function resolveSafeRuntimeUrl(
  raw: string,
  options?: { lookup?: DnsLookup },
): Promise<ResolvedRuntimeUrl> {
  const parsed = parseHttpUrl(raw);
  assertPublicHostname(parsed.hostname);
  assertAllowedPort(parsed);

  const hostname = parsed.hostname;
  if (net.isIP(hostname) !== 0) {
    return { href: parsed.href, records: [] };
  }

  const lookup = options?.lookup ?? nodeDnsLookup;
  let records: ReadonlyArray<{ address: string; family: number }>;
  try {
    records = await lookup(hostname);
  } catch {
    throw new PublicError(UNRESOLVED_RUNTIME_URL_MESSAGE);
  }
  if (records.length === 0) {
    throw new PublicError(UNRESOLVED_RUNTIME_URL_MESSAGE);
  }
  try {
    validateResolvedAddresses(parsed.href, hostname, records);
  } catch {
    throw new PublicError(UNSAFE_RUNTIME_URL_MESSAGE);
  }
  return { href: parsed.href, records };
}

function addressSetKey(
  records: ReadonlyArray<{ address: string; family: number }>,
): string {
  return records
    .map((record) => `${record.family}:${record.address}`)
    .sort()
    .join(",");
}

/**
 * Resolve twice and reject when the set changes. Chromium re-resolves at connect time,
 * so this narrows the rebinding window; it does not close it.
 */
export async function assertStableRuntimeDns(
  raw: string,
  options?: { lookup?: DnsLookup },
): Promise<string> {
  const first = await resolveSafeRuntimeUrl(raw, options);
  const second = await resolveSafeRuntimeUrl(raw, options);
  if (addressSetKey(first.records) !== addressSetKey(second.records)) {
    throw new PublicError(DNS_REBIND_MESSAGE);
  }
  return second.href;
}

export async function allowRuntimeNavigation(
  url: string,
  options?: { lookup?: DnsLookup },
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await assertSafeRuntimeUrl(url, options);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: publicMessage(error, UNSAFE_RUNTIME_URL_MESSAGE),
    };
  }
}

export function createRedirectHopGuard(
  maxHops: number = MAX_RUNTIME_REDIRECT_HOPS,
): {
  countHop: (resourceType: string) => void;
  hops: () => number;
} {
  let hops = 0;
  return {
    countHop(resourceType: string) {
      if (resourceType !== "document") return;
      hops += 1;
      if (hops > maxHops) {
        throw new PublicError(TOO_MANY_REDIRECTS_MESSAGE);
      }
    },
    hops: () => hops,
  };
}
