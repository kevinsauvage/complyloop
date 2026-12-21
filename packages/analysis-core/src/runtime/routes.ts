/**
 * Absolute URLs pass through so the scan-time SSRF gate can refuse them.
 * No `["/"]` default here: storage keeps `[]` for "not configured".
 */
export function normalizeRoutes(routes: ReadonlyArray<string>): string[] {
  return routes
    .map((route) => route.trim())
    .filter((route) => route.length > 0)
    .map((route) =>
      route.startsWith("/") || /^https?:\/\//i.test(route)
        ? route
        : `/${route}`,
    );
}
