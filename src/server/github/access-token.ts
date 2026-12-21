import "server-only";

import { cookies } from "next/headers";
import { getToken } from "next-auth/jwt";

import { resolveAuthSecret, sessionCookieIsSecure } from "@/auth-secret";
import {
  assertProductionGitHubAuth,
  isGitHubAuthConfigured,
} from "@/server/github/auth-config";
import {
  clearStoredGitHubToken,
  getStoredGitHubTokenWithExpiry,
  isTokenRefreshError,
  refreshGitHubToken,
} from "@/server/github/github-tokens";

/** The stored row is cleared only on `revoked`; transient failures keep it for retry. */
export type GitHubTokenState =
  | { state: "valid"; token: string }
  | { state: "revoked" }
  | { state: "missing" };

export async function getGitHubAccessTokenState(): Promise<GitHubTokenState> {
  if (!isGitHubAuthConfigured()) return { state: "missing" };
  assertProductionGitHubAuth();
  const cookieStore = await cookies();
  const cookieHeader = cookieStore
    .getAll()
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
  if (!cookieHeader) return { state: "missing" };

  const token = await getToken({
    req: { headers: { cookie: cookieHeader } },
    secret: resolveAuthSecret(),
    secureCookie: sessionCookieIsSecure(),
  });
  if (typeof token?.sub !== "string") return { state: "missing" };

  const stored = await getStoredGitHubTokenWithExpiry(token.sub);
  if (!stored) return { state: "missing" };

  if (
    stored.expiresAt &&
    new Date(stored.expiresAt) <= new Date(Date.now() + 60_000) &&
    stored.refreshToken
  ) {
    try {
      const refreshed = await refreshGitHubToken({
        userId: token.sub,
        refreshToken: stored.refreshToken,
      });
      return { state: "valid", token: refreshed.accessToken };
    } catch (error) {
      if (isTokenRefreshError(error) && error.reason === "revoked") {
        await clearStoredGitHubToken(token.sub);
        return { state: "revoked" };
      }
      return { state: "missing" };
    }
  }

  return { state: "valid", token: stored.accessToken };
}

/** Server-only. An undecryptable row throws `github_token_unreadable`; it is not "not connected". */
export async function getGitHubAccessToken(): Promise<string | null> {
  const state = await getGitHubAccessTokenState();
  return state.state === "valid" ? state.token : null;
}
