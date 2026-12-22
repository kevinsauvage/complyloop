import "server-only";

import { hkdfSync } from "node:crypto";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import {
  type DrizzleDb,
  getDrizzle,
  withNamedPostgresAdvisoryLock,
} from "@complyloop/db/postgres";
import {
  deleteGithubTokenRowByUserId,
  findGithubTokenRowByUserId,
  upsertGithubTokenRow,
} from "@complyloop/db/repo/github-tokens";

import { resolveAuthSecret } from "@/auth-secret";

import { openAead, sealAead } from "../aead";
import { reportError } from "../observability";

interface EncryptedTokenEntry {
  v: 1;
  iv: string;
  tag: string;
  ciphertext: string;
  updatedAt: string;
  refreshToken?: string;
  expiresAt?: string;
}

/** Separate from the session-signing use of the same secret. Rotating it means signing in again. */
function deriveKey(): Buffer {
  if (!process.env.AUTH_SECRET) {
    throw new Error(
      "AUTH_SECRET is required to encrypt/decrypt stored GitHub tokens.",
    );
  }
  return Buffer.from(
    hkdfSync(
      "sha256",
      resolveAuthSecret(),
      "",
      "complyloop:github-tokens:v1",
      32,
    ),
  );
}

/** The user id is AAD: a ciphertext copied into another user's row fails to open. */
export function encryptToken(
  accessToken: string,
  userId: string,
): EncryptedTokenEntry {
  return {
    v: 1,
    ...sealAead(accessToken, deriveKey(), userId),
    updatedAt: new Date().toISOString(),
  };
}

export function decryptToken(
  entry: EncryptedTokenEntry,
  userId: string,
): string {
  return openAead(entry, deriveKey(), userId);
}

export async function storeUserGitHubToken(
  userId: string,
  accessToken: string,
  refreshToken?: string,
  expiresAt?: string,
  db?: DrizzleDb,
): Promise<void> {
  if (!userId || !accessToken) return;
  const entry = encryptToken(accessToken, userId);
  const drizzle = db ?? (await getDrizzle());

  let refreshEntry: EncryptedTokenEntry | null = null;
  if (refreshToken) {
    refreshEntry = encryptToken(refreshToken, userId);
  }

  await upsertGithubTokenRow(drizzle, {
    userId,
    v: entry.v,
    iv: entry.iv,
    tag: entry.tag,
    ciphertext: entry.ciphertext,
    updatedAt: entry.updatedAt,
    refreshToken: refreshEntry?.ciphertext ?? null,
    refreshIv: refreshEntry?.iv ?? null,
    refreshTag: refreshEntry?.tag ?? null,
    expiresAt: expiresAt ?? null,
  });
}

export interface StoredGitHubToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
}

export async function getStoredGitHubTokenWithExpiry(
  userId: string,
  db?: DrizzleDb,
): Promise<StoredGitHubToken | null> {
  const row = await findGithubTokenRowByUserId(
    db ?? (await getDrizzle()),
    userId,
  );
  if (!row) return null;
  try {
    const accessToken = decryptToken(
      {
        v: 1,
        iv: row.iv,
        tag: row.tag,
        ciphertext: row.ciphertext,
        updatedAt: row.updatedAt,
      },
      userId,
    );
    const refreshToken =
      row.refreshToken && row.refreshIv && row.refreshTag
        ? decryptToken(
            {
              v: 1,
              iv: row.refreshIv,
              tag: row.refreshTag,
              ciphertext: row.refreshToken,
              updatedAt: row.updatedAt,
            },
            userId,
          )
        : undefined;
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
    };
  } catch (error) {
    // An undecryptable row is a server problem (AUTH_SECRET rotated), not "never connected".
    reportError(error, { code: "github_token_unreadable", userId });
    throw new PublicError(
      "Your saved GitHub connection can't be read. Sign out and sign in again to reconnect GitHub.",
      "github_token_unreadable",
    );
  }
}

export async function clearStoredGitHubToken(userId: string): Promise<void> {
  if (!userId) return;
  await deleteGithubTokenRowByUserId(await getDrizzle(), userId);
}

export interface RefreshGitHubTokenInput {
  userId: string;
  refreshToken: string;
}

export interface RefreshGitHubTokenResult {
  accessToken: string;
  expiresAt: string;
}

/** `revoked` means reconnect; `transient` keeps the row and retries. */
export type TokenRefreshFailureReason = "revoked" | "transient";

export class TokenRefreshError extends Error {
  readonly reason: TokenRefreshFailureReason;

  constructor(reason: TokenRefreshFailureReason, message: string) {
    super(message);
    this.name = "TokenRefreshError";
    this.reason = reason;
  }
}

export function isTokenRefreshError(
  error: unknown,
): error is TokenRefreshError {
  return error instanceof TokenRefreshError;
}

export async function refreshGitHubToken(
  input: RefreshGitHubTokenInput,
): Promise<RefreshGitHubTokenResult> {
  const clientId = process.env.AUTH_GITHUB_ID;
  const clientSecret = process.env.AUTH_GITHUB_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "AUTH_GITHUB_ID and AUTH_GITHUB_SECRET are required to refresh GitHub tokens.",
    );
  }

  // GitHub rotates the refresh token, so concurrent refreshes make the loser read as revoked:
  // serialize per user, holding the lock across the network call.
  const drizzle = await getDrizzle();
  return withNamedPostgresAdvisoryLock(
    drizzle,
    `github-token-refresh:${input.userId}`,
    (tx) => refreshGitHubTokenLocked(tx, input, clientId, clientSecret),
  );
}

async function refreshGitHubTokenLocked(
  db: DrizzleDb,
  input: RefreshGitHubTokenInput,
  clientId: string,
  clientSecret: string,
): Promise<RefreshGitHubTokenResult> {
  const stored = await getStoredGitHubTokenWithExpiry(input.userId, db);
  if (
    stored?.expiresAt &&
    new Date(stored.expiresAt).getTime() > Date.now() + 60_000
  ) {
    return { accessToken: stored.accessToken, expiresAt: stored.expiresAt };
  }
  const refreshToken = stored?.refreshToken ?? input.refreshToken;
  if (!refreshToken) {
    throw new TokenRefreshError(
      "transient",
      "No refresh token is stored for this user; sign in again to reconnect GitHub.",
    );
  }

  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
    // Bound the refresh: a stalled GitHub must not hang the request handler.
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    let failure: TokenRefreshFailureReason = "transient";
    try {
      const body = (await response.clone().json()) as { error?: unknown };
      if (response.status === 400 && body.error === "invalid_grant") {
        failure = "revoked";
      }
    } catch {}
    throw new TokenRefreshError(
      failure,
      `GitHub token refresh failed with status ${response.status}`,
    );
  }

  const data = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
    /** GitHub reports a dead refresh token with HTTP 200 + an `error` body. */
    error?: string;
  };

  if (data.error) {
    const revoked =
      data.error === "bad_refresh_token" || data.error === "invalid_grant";
    throw new TokenRefreshError(
      revoked ? "revoked" : "transient",
      `GitHub token refresh failed: ${data.error}`,
    );
  }

  if (!data.access_token) {
    throw new TokenRefreshError(
      "transient",
      "GitHub token refresh returned no access_token.",
    );
  }

  const accessToken = data.access_token;
  const now = new Date();
  const expiresAt = data.expires_in
    ? new Date(now.getTime() + data.expires_in * 1000).toISOString()
    : new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString();

  await storeUserGitHubToken(
    input.userId,
    accessToken,
    data.refresh_token ?? refreshToken,
    expiresAt,
    db,
  );

  return {
    accessToken,
    expiresAt,
  };
}
