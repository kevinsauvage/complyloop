/**
 * The runtime drop must not apply repo-wide: the audit only renders `runtimeRoutes`. Anything unmappable
 * counts as uncovered; no discoverable page files returns `null` (unknown), which keeps AST findings.
 */
import path from "node:path";

import type { RuntimeFileCoverage } from "@complyloop/analysis-core/merge-findings";
import { listSourceFiles } from "@complyloop/analysis-core/source-files";

const APP_ROOTS = ["src/app", "app"];
const PAGES_ROOTS = ["src/pages", "pages"];
const PAGE_EXTENSIONS = new Set(["tsx", "jsx", "ts", "js"]);

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

/** Drops route-group `(x)`, parallel-slot `@x`, and private `_x` segments. */
function routeFromSegments(segments: readonly string[]): string {
  const kept = segments.filter(
    (segment) =>
      !segment.startsWith("(") &&
      !segment.startsWith("@") &&
      !segment.startsWith("_"),
  );
  return kept.length === 0 ? "/" : `/${kept.join("/")}`;
}

export function appPageRoute(relativePath: string): string | null {
  const posix = toPosix(relativePath);
  for (const root of APP_ROOTS) {
    const prefix = `${root}/`;
    if (!posix.startsWith(prefix)) continue;
    const segments = posix.slice(prefix.length).split("/");
    const file = segments.pop() ?? "";
    const dot = file.lastIndexOf(".");
    if (dot < 0 || file.slice(0, dot) !== "page") return null;
    if (!PAGE_EXTENSIONS.has(file.slice(dot + 1))) return null;
    return routeFromSegments(segments);
  }
  return null;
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
    return routeFromSegments(routeSegments);
  }
  return null;
}

function pageRouteOf(relativePath: string): string | null {
  return appPageRoute(relativePath) ?? pagesPageRoute(relativePath);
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

export function routeMatches(pageRoute: string, scannedRoute: string): boolean {
  const page = segmentsOf(pageRoute);
  const scanned = segmentsOf(scannedRoute);
  for (let index = 0; index < page.length; index += 1) {
    const segment = page[index]!;
    if (/^\[\[?\.\.\..+\]\]?$/.test(segment)) return true;
    if (index >= scanned.length) return false;
    if (/^\[.+\]$/.test(segment)) continue;
    if (segment !== scanned[index]) return false;
  }
  return page.length === scanned.length;
}

export function buildRuntimeCoverage(
  rootPath: string,
  scannedRoutes: readonly string[],
): RuntimeFileCoverage | null {
  const pageFiles = listSourceFiles(rootPath, "script")
    .map((absolute) => toPosix(path.relative(rootPath, absolute)))
    .filter((relative) => pageRouteOf(relative) !== null);
  if (pageFiles.length === 0) return null;

  const routes = scannedRoutes.map(normalizeScannedRoute);
  const coveredFiles = new Set<string>();
  let fullyCovered = true;
  for (const file of pageFiles) {
    const route = pageRouteOf(file);
    if (route && routes.some((candidate) => routeMatches(route, candidate))) {
      coveredFiles.add(file);
    } else {
      fullyCovered = false;
    }
  }
  return { fullyCovered, coveredFiles };
}
