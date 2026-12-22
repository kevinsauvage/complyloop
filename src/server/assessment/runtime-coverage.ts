/**
 * The runtime drop must not apply repo-wide: the audit only renders `runtimeRoutes`. Anything unmappable
 * counts as uncovered; no discoverable page files returns `null` (unknown), which keeps AST findings.
 */
import fs from "node:fs";
import path from "node:path";

import type { RuntimeFileCoverage } from "@complyloop/analysis-core/merge-findings";
import { listSourceFiles } from "@complyloop/analysis-core/source-files";

const APP_ROOTS = ["src/app", "app"];
const PAGES_ROOTS = ["src/pages", "pages"];
const PAGE_EXTENSIONS = new Set(["tsx", "jsx", "ts", "js"]);

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

const INTERCEPTING_SEGMENT = /^\(\.{1,3}\)/;

function toRoute(segments: readonly string[]): string {
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function appPageSegments(relativePath: string): string[] | null {
  const posix = toPosix(relativePath);
  for (const root of APP_ROOTS) {
    const prefix = `${root}/`;
    if (!posix.startsWith(prefix)) continue;
    const segments = posix.slice(prefix.length).split("/");
    const file = segments.pop() ?? "";
    const dot = file.lastIndexOf(".");
    if (dot < 0 || file.slice(0, dot) !== "page") return null;
    if (!PAGE_EXTENSIONS.has(file.slice(dot + 1))) return null;
    // Next.js never routes a private `_folder`.
    if (segments.some((segment) => segment.startsWith("_"))) return null;
    return segments;
  }
  return null;
}

/** An intercepting route renders only on client-side navigation, so an audit never sees it. */
function isInterceptingPage(relativePath: string): boolean {
  return (appPageSegments(relativePath) ?? []).some((segment) =>
    INTERCEPTING_SEGMENT.test(segment),
  );
}

export function appPageRoute(relativePath: string): string | null {
  const segments = appPageSegments(relativePath);
  if (segments === null || isInterceptingPage(relativePath)) return null;
  return toRoute(
    segments
      .filter((segment) => !segment.startsWith("(") && !segment.startsWith("@"))
      .map((segment) => segment.replace(/^%5F/i, "_")),
  );
}

export function pagesPageRoute(relativePath: string): string | null {
  const posix = toPosix(relativePath);
  for (const root of PAGES_ROOTS) {
    const prefix = `${root}/`;
    if (!posix.startsWith(prefix)) continue;
    const segments = posix.slice(prefix.length).split("/");
    const file = segments.pop() ?? "";
    const dot = file.lastIndexOf(".");
    if (dot < 0 || !PAGE_EXTENSIONS.has(file.slice(dot + 1))) return null;
    const name = file.slice(0, dot);
    if (name.startsWith("_") || segments[0] === "api") return null;
    const routeSegments = name === "index" ? segments : [...segments, name];
    return toRoute(routeSegments);
  }
  return null;
}

function pageRouteOf(relativePath: string): string | null {
  return appPageRoute(relativePath) ?? pagesPageRoute(relativePath);
}

export function pathnameOfUrl(url: string): string | null {
  try {
    const pathname = new URL(url).pathname.replace(/\/+$/, "");
    return pathname === "" ? "/" : pathname;
  } catch {
    return null;
  }
}

function normalizeScannedRoute(route: string): string {
  let value = route;
  if (/^https?:\/\//i.test(value)) {
    try {
      value = new URL(value).pathname;
    } catch {
      // Keep the raw value; matching then misses, which is fail-closed.
    }
  }
  value = (value.split(/[?#]/)[0] ?? value).replace(/\/+$/, "");
  return value === "" ? "/" : value;
}

function segmentsOf(route: string): string[] {
  return route.split("/").filter((segment) => segment.length > 0);
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Next.js order: static, then `[x]`, then `[...x]`, then `[[...x]]`. */
function segmentRank(segment: string): number {
  if (/^\[\[\.\.\..+\]\]$/.test(segment)) return 3;
  if (/^\[\.\.\..+\]$/.test(segment)) return 2;
  return /^\[.+\]$/.test(segment) ? 1 : 0;
}

export function routeMatches(pageRoute: string, scannedRoute: string): boolean {
  const page = segmentsOf(pageRoute);
  const scanned = segmentsOf(scannedRoute).map(decodeSegment);
  for (let index = 0; index < page.length; index += 1) {
    const segment = page[index]!;
    const rank = segmentRank(segment);
    if (rank === 3) return true;
    if (index >= scanned.length) return false;
    if (rank === 2) return true;
    if (rank === 0 && segment !== scanned[index]) return false;
  }
  return page.length === scanned.length;
}

/** Of two routes matching the same URL, the one Next.js renders sorts first. */
function compareSpecificity(left: string, right: string): number {
  const a = segmentsOf(left);
  const b = segmentsOf(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    // Only an optional catch-all can outlast the other route: the exact route wins.
    const rankA = index < a.length ? segmentRank(a[index]!) : -1;
    const rankB = index < b.length ? segmentRank(b[index]!) : -1;
    if (rankA !== rankB) return rankA - rankB;
  }
  return 0;
}

export function buildRuntimeCoverage(
  rootPath: string,
  scannedRoutes: readonly string[],
): RuntimeFileCoverage | null {
  // Next.js ignores `src/app` and `src/pages` when the root folder exists.
  const ignoredRoots = ["app", "pages"]
    .filter((folder) => fs.existsSync(path.join(rootPath, folder)))
    .map((folder) => `src/${folder}/`);
  const files = listSourceFiles(rootPath, "script")
    .map((absolute) => toPosix(path.relative(rootPath, absolute)))
    .filter((file) => !ignoredRoots.some((root) => file.startsWith(root)));
  // Files sharing a route are parallel slots: Next.js renders them together.
  const filesByRoute = new Map<string, string[]>();
  for (const file of files) {
    const route = pageRouteOf(file);
    if (route === null) continue;
    filesByRoute.set(route, [...(filesByRoute.get(route) ?? []), file]);
  }
  if (filesByRoute.size === 0) return null;

  const renderedRoutes = new Set<string>();
  for (const scanned of scannedRoutes.map(normalizeScannedRoute)) {
    const [rendered] = [...filesByRoute.keys()]
      .filter((route) => routeMatches(route, scanned))
      .sort(compareSpecificity);
    if (rendered !== undefined) renderedRoutes.add(rendered);
  }
  return {
    fullyCovered:
      renderedRoutes.size === filesByRoute.size &&
      !files.some(isInterceptingPage),
    coveredFiles: new Set(
      [...renderedRoutes].flatMap((route) => filesByRoute.get(route) ?? []),
    ),
  };
}
