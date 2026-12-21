import "server-only";

import { isProductionRuntime } from "@/auth-secret";

import { assertProductionGitHubApp } from "./github-app";

export function isGitHubAuthConfigured(): boolean {
  return Boolean(
    process.env.AUTH_SECRET &&
    process.env.AUTH_GITHUB_ID &&
    process.env.AUTH_GITHUB_SECRET,
  );
}

/** Skips the build phase so `next build` still works. */
export function assertProductionGitHubAuth(): void {
  if (!isProductionRuntime()) return;
  if (!isGitHubAuthConfigured()) return;
  if (!process.env.AUTH_URL) {
    throw new Error(
      "AUTH_URL is required in production when GitHub auth is configured (see docs/vercel.md).",
    );
  }
  assertProductionGitHubApp();
}
