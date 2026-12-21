const DEV_ONLY_AUTH_SECRET = "dev-only-auth-secret-not-for-production";

const PLACEHOLDER_AUTH_SECRETS = new Set([
  "replace-me",
  "e2e-secret-change-me",
  DEV_ONLY_AUTH_SECRET,
]);

function isProductionRuntime(): boolean {
  return (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  );
}

function isPlaceholderAuthSecret(secret: string): boolean {
  return PLACEHOLDER_AUTH_SECRETS.has(secret);
}

/** Production never falls back to the dev secret: it would let anyone forge sessions or decrypt tokens. */
export function resolveAuthSecret(): string {
  if (process.env.AUTH_SECRET) {
    if (
      isProductionRuntime() &&
      isPlaceholderAuthSecret(process.env.AUTH_SECRET)
    ) {
      throw new Error(
        "AUTH_SECRET is a known placeholder. Set a unique secret (see docs/vercel.md).",
      );
    }
    return process.env.AUTH_SECRET;
  }
  if (isProductionRuntime()) {
    throw new Error(
      "AUTH_SECRET is required in production (see docs/vercel.md). Refusing to use the dev-only fallback.",
    );
  }
  return DEV_ONLY_AUTH_SECRET;
}

/**
 * Passed to Auth.js as `useSecureCookies` and to every `getToken()`, so the `__Secure-` cookie name
 * always matches. Same URL precedence as Auth.js.
 */
export function sessionCookieIsSecure(): boolean {
  const url = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL;
  if (!url) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export { isProductionRuntime };
