const AUTH_ERROR_COPY: Record<string, string> = {
  AccessDenied:
    "You denied GitHub access. Retry and approve access to continue.",
  OAuthAccountNotLinked:
    "This GitHub account is already linked to another sign-in method. Use the original method or contact your administrator.",
  Verification:
    "The sign-in attempt expired or was already used. Please try again.",
  Configuration: "Sign-in is misconfigured — contact your administrator.",
};

const FALLBACK_AUTH_ERROR_COPY =
  "Sign-in with GitHub failed. Please try again — if it keeps failing, contact your administrator.";

/** `Object.hasOwn`, not an index: `?error=constructor` resolves to a function React cannot render. */
export function authErrorCopy(error: string | null): string | null {
  if (!error) return null;
  const copy = Object.hasOwn(AUTH_ERROR_COPY, error)
    ? AUTH_ERROR_COPY[error]
    : undefined;
  return copy ?? FALLBACK_AUTH_ERROR_COPY;
}
