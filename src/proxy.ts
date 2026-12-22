import { type NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";

import { resolveAuthSecret, sessionCookieIsSecure } from "@/auth-secret";
import { safeCallbackUrl } from "@/core/callback-url";

// Duplicated from `@/auth`: importing it would pull NextAuth, DB clients and tokens into the proxy bundle.
function isGitHubAuthConfigured(): boolean {
  return Boolean(
    process.env.AUTH_SECRET &&
    process.env.AUTH_GITHUB_ID &&
    process.env.AUTH_GITHUB_SECRET,
  );
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

function isOpenMarketingPath(pathname: string): boolean {
  const normalized = normalizePath(pathname);
  return (
    normalized === "/" ||
    normalized === "/legal" ||
    normalized.startsWith("/legal/")
  );
}

function isPublicPath(pathname: string): boolean {
  return normalizePath(pathname) === "/login" || isOpenMarketingPath(pathname);
}

/** `empty` = fetch (prefetch/RSC), not a navigation; no label still gets challenged. */
function isBackgroundRequest(req: NextRequest): boolean {
  const destination = req.headers.get("sec-fetch-dest");
  return (
    destination !== null &&
    destination !== "document" &&
    destination !== "iframe"
  );
}

function basicAuthCredentials(): {
  username: string;
  password: string;
} | null {
  const username = process.env.BASIC_AUTH_USERNAME?.trim();
  const password = process.env.BASIC_AUTH_PASSWORD ?? "";
  if (!username || !password) return null;
  return { username, password };
}

/** Constant-time comparison without node:crypto (unavailable on edge). */
function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

function isBasicAuthSatisfied(
  header: string | null,
  expected: { username: string; password: string },
): boolean {
  if (!header?.startsWith("Basic ")) return false;
  let decoded: string;
  try {
    decoded = atob(header.slice("Basic ".length).trim());
  } catch {
    return false;
  }
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  return (
    timingSafeEqualString(decoded.slice(0, separator), expected.username) &&
    timingSafeEqualString(decoded.slice(separator + 1), expected.password)
  );
}

/**
 * Next stamps the nonce from the request header, so protected pages must be dynamic. Deliberate: dev
 * `unsafe-eval` + `ws:` (HMR), `style-src 'unsafe-inline'` (Radix), no `upgrade-insecure-requests` (HSTS).
 */
function buildContentSecurityPolicy(nonce: string): string {
  const isDev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data: https://avatars.githubusercontent.com",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  ].join("; ");
}

function nextWithCsp(request: NextRequest, nonce: string): NextResponse {
  const csp = buildContentSecurityPolicy(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  // A cached Basic credential makes Sentry read `authorization` as DSN auth (400, sentry-javascript#8341).
  if (pathname === "/monitoring" || pathname.startsWith("/monitoring/")) {
    if (req.headers.has("authorization")) {
      const headers = new Headers(req.headers);
      headers.delete("authorization");
      return NextResponse.next({ request: { headers } });
    }
    return;
  }

  if (pathname.startsWith("/api/")) return;

  const nonce = btoa(crypto.randomUUID());

  // Before the GitHub-auth early return so `BASIC_AUTH_*` without `AUTH_*` still gates (never fails open).
  const basicAuth = isOpenMarketingPath(pathname)
    ? null
    : basicAuthCredentials();
  if (
    basicAuth &&
    !isBasicAuthSatisfied(req.headers.get("authorization"), basicAuth)
  ) {
    // A `<Link>` prefetch of /login would otherwise open the password dialog on a public page.
    return new NextResponse("Authentication required.", {
      status: 401,
      headers: isBackgroundRequest(req)
        ? undefined
        : { "WWW-Authenticate": 'Basic realm="ComplyLoop", charset="UTF-8"' },
    });
  }

  if (!isGitHubAuthConfigured()) return nextWithCsp(req, nonce);

  const token = await getToken({
    req,
    secret: resolveAuthSecret(),
    // Must mirror the cookie name Auth.js chose at sign-in; see `sessionCookieIsSecure`.
    secureCookie: sessionCookieIsSecure(),
  });
  const isLoggedIn = Boolean(token);
  const isPublic = isPublicPath(pathname);

  if (!isLoggedIn && !isPublic) {
    const loginUrl = req.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    const callbackUrl = `${pathname}${search}`;
    if (callbackUrl !== "/") {
      loginUrl.searchParams.set("callbackUrl", callbackUrl);
    }
    return NextResponse.redirect(loginUrl);
  }

  if (isLoggedIn && normalizePath(pathname) === "/login") {
    const dashboardUrl = req.nextUrl.clone();
    const target = new URL(
      safeCallbackUrl(req.nextUrl.searchParams.get("callbackUrl")),
      req.nextUrl,
    );
    dashboardUrl.pathname = target.pathname;
    dashboardUrl.search = target.search;
    return NextResponse.redirect(dashboardUrl);
  }

  return nextWithCsp(req, nonce);
}

export const config = {
  // `/monitoring` must match so the branch above strips the cached Basic credential.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
