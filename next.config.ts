// `@sentry/nextjs/config`: the root export is deprecated in v11.
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

/** ALLOWED_DEV_ORIGINS → bare hosts (scheme/path stripped, lowercased). */

function parseAllowedDevOrigins(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((raw) =>
      raw
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .split("/")[0]
        ?.trim(),
    )
    .filter((host): host is string => Boolean(host));
}

const nextConfig: NextConfig = {
  // No framework fingerprinting via `X-Powered-By`.
  poweredByHeader: false,
  // `images.domains` is deprecated in v16 — use `remotePatterns`.
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
    ],
  },
  // Dev-only: log fetch URLs (cache hits/misses) to the terminal.
  logging: {
    fetches: { fullUrl: true },
  },
  // `cacheComponents` is off on purpose: enabling it means adopting the
  // Cache Components model, not renaming a flag.
  // Worker-only engines and `isomorphic-git` stay out of the Turbopack graph.
  serverExternalPackages: [
    "linkinator",
    "playwright-core",
    "isomorphic-git",
    "axe-core",
    "html-validate",
  ],
  // Tracing follows JS imports only, and `playwright-core` reads
  // `browsers.json` at load time: include that file (1 KB) or the scan dies
  // with "Cannot find module .../browsers.json".
  outputFileTracingIncludes: {
    "/*": ["./node_modules/playwright-core/browsers.json"],
  },
  // Runtime-audit engines are worker-only; keep the ~80 MB out of every Vercel
  // function's trace even if a future import re-introduces reachability. The
  // trailing `*` also matches Turbopack's `playwright-core-<hash>` staging dir.
  // `axe-core` is NOT excluded: `eslint-plugin-jsx-a11y` requires it at load and
  // is bundled into the shared server chunk — excluding it 500s that chunk.
  outputFileTracingExcludes: {
    "/*": [
      "./node_modules/playwright-core*",
      "./node_modules/html-validate*",
      "./node_modules/linkinator*",
    ],
  },
  transpilePackages: [
    "@complyloop/analysis-core",
    "@complyloop/analysis-core/contract",
    "@complyloop/db",
  ],
  // Ignore lockfiles above this directory.
  turbopack: {
    root: __dirname,
  },
  // Typed hrefs; run `next typegen` after moving routes.
  typedRoutes: true,
  // Stable in Next 16; the Babel implementation replaces the removed Rust flag.
  reactCompiler: true,
  experimental: {
    // Not in Next's default list: rewrite the barrel to per-primitive imports.
    optimizePackageImports: ["radix-ui"],
  },
  // Dev-only (403 otherwise); full URLs are normalized. Use `*.ngrok-free.dev`:
  // free subdomains change on every restart.
  allowedDevOrigins: parseAllowedDevOrigins(process.env.ALLOWED_DEV_ORIGINS),
  // Baseline hardening. The CSP is per-request (nonce) and lives in
  // `src/proxy.ts`.
  async headers() {
    const securityHeaders = [
      {
        key: "Strict-Transport-Security",
        value: "max-age=63072000; includeSubDomains",
      },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=()",
      },
    ];
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default withSentryConfig(nextConfig, {
  org: "kevin-6c",

  project: "javascript-nextjs",

  // Explicit so a missing token fails loudly at build time instead of
  // silently skipping source-map upload (plugin also reads the env var).
  authToken: process.env.SENTRY_AUTH_TOKEN,

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  widenClientFileUpload: true,

  // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  tunnelRoute: "/monitoring",

  webpack: {
    treeshake: {
      removeDebugLogging: true,
    },
  },
});
