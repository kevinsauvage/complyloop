/**
 * Sitemap parsing for the preview-URL picker: pure and network-free, bounded
 * (a hostile document must not grow memory or the option list). `fast-xml-parser`
 * scans linearly where a `<loc>` regex backtracked quadratically.
 */

import { XMLParser } from "fast-xml-parser";

import { normalizeRoutes } from "./routes.ts";

export const SITEMAP_MAX_LOCS = 1_000;

export const SITEMAP_MAX_DOCUMENTS = 5;

export const SITEMAP_MAX_URLS = 200;

const MAX_LOC_DEPTH = 4;

const parser = new XMLParser({
  ignoreAttributes: true,
  ignoreDeclaration: true,
  parseTagValue: false,
});

export type SitemapDocumentKind = "urlset" | "index" | "unknown";

export interface ParsedSitemapDocument {
  kind: SitemapDocumentKind;
  locs: string[];
  truncated: boolean;
}

/** An index wins over a urlset: its child list read as pages offers `.xml` routes. */
function rootKind(tree: object): SitemapDocumentKind {
  const roots = Object.keys(tree);
  if (roots.some((key) => /(^|:)sitemapindex$/i.test(key))) return "index";
  if (roots.some((key) => /(^|:)urlset$/i.test(key))) return "urlset";
  return "unknown";
}

/**
 * `<loc>` values in document order, wherever nested: generators do wrap their
 * root. `image:loc` never matches — its key carries the prefix.
 */
function collectLocs(
  node: unknown,
  depth: number,
  locs: string[],
  state: { truncated: boolean },
): void {
  if (state.truncated || depth > MAX_LOC_DEPTH) return;
  if (Array.isArray(node)) {
    for (const item of node) collectLocs(item, depth, locs, state);
    return;
  }
  if (typeof node !== "object" || node === null) return;

  for (const [key, value] of Object.entries(node)) {
    if (key === "loc") {
      if (typeof value !== "string") continue;
      const loc = value.trim();
      if (loc.length === 0) continue;
      if (locs.length >= SITEMAP_MAX_LOCS) {
        state.truncated = true;
        return;
      }
      locs.push(loc);
      continue;
    }
    collectLocs(value, depth + 1, locs, state);
  }
}

/**
 * A broken document yields `kind: "unknown"` and no locations — the picker
 * already lets the user add pages by hand.
 */
export function parseSitemapDocument(xml: string): ParsedSitemapDocument {
  let tree: unknown;
  try {
    tree = parser.parse(xml);
  } catch {
    return { kind: "unknown", locs: [], truncated: false };
  }
  if (typeof tree !== "object" || tree === null) {
    return { kind: "unknown", locs: [], truncated: false };
  }

  const locs: string[] = [];
  const state = { truncated: false };
  collectLocs(tree, 0, locs, state);
  return { kind: rootKind(tree), locs, truncated: state.truncated };
}

/** `Sitemap:` directives: absolute or site-relative; unparseable ones are dropped. */
export function robotsSitemapUrls(
  robotsTxt: string,
  baseUrl: string,
): string[] {
  const base = parseHttpUrl(baseUrl);
  if (!base) return [];

  const urls: string[] = [];
  const seen = new Set<string>();
  for (const line of robotsTxt.split(/\r?\n/)) {
    const match = /^\s*sitemap\s*:\s*(\S+)\s*$/i.exec(line);
    const raw = match?.[1];
    if (raw === undefined) continue;
    const resolved = parseHttpUrl(raw, base);
    if (!resolved) continue;
    if (seen.has(resolved.href)) continue;
    seen.add(resolved.href);
    urls.push(resolved.href);
    if (urls.length >= SITEMAP_MAX_DOCUMENTS) break;
  }
  return urls;
}

function parseHttpUrl(raw: string, base?: URL): URL | null {
  let parsed: URL;
  try {
    parsed = base ? new URL(raw.trim(), base) : new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  return parsed;
}

/**
 * Same-origin paths in document order. Cross-origin is dropped (the audit only
 * visits the preview origin); an audit identifies a page by path.
 */
export function sitemapPathsFromLocs(
  locs: readonly string[],
  baseUrl: string,
  options?: { limit?: number },
): { paths: string[]; truncated: boolean } {
  const base = parseHttpUrl(baseUrl);
  if (!base) return { paths: [], truncated: false };
  const limit = options?.limit ?? SITEMAP_MAX_URLS;

  const paths: string[] = [];
  const seen = new Set<string>();
  for (const loc of locs) {
    const resolved = parseHttpUrl(loc, base);
    if (!resolved || resolved.origin !== base.origin) continue;
    const [path] = normalizeRoutes([resolved.pathname]);
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
  }

  return { paths: paths.slice(0, limit), truncated: paths.length > limit };
}
