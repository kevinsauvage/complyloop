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

const EXTRA_BLOCKED_HOSTNAMES: BlockedHostnamePolicy = {
  exact: ["metadata.google.internal", "metadata.goog", "metadata"],
  suffixes: [".internal"],
};

const ALLOWED_PORTS = new Set(["80", "443"]);

export type DnsLookup = (
  hostname: string,
) => Promise<ReadonlyArray<{ address: string; family: number }>>;

const nodeDnsLookup: DnsLookup = (hostname) =>
  dns.lookup(hostname, { all: true });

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
      // One failed answer must not refuse the host for the rest of the audit.
      pending.catch(() => cache.delete(hostname));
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

/** The host as sockets want it: an IPv6 literal without its URL brackets. */
export function connectHostname(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, "$1");
}

export async function resolveSafeRuntimeUrl(
  raw: string,
  options?: { lookup?: DnsLookup },
): Promise<ResolvedRuntimeUrl> {
  const parsed = parseHttpUrl(raw);
  assertPublicHostname(parsed.hostname);
  assertAllowedPort(parsed);

  const hostname = connectHostname(parsed);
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
    // Use what it returns: it drops `0.0.0.0` and `::`, which would connect to this machine.
    records = validateResolvedAddresses(parsed.href, hostname, records);
  } catch {
    throw new PublicError(UNSAFE_RUNTIME_URL_MESSAGE);
  }
  return { href: parsed.href, records };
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
