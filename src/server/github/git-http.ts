import "server-only";

/**
 * Git over HTTPS expects the token as the Basic password (`x-access-token:<token>`);
 * `Bearer` works for REST but not git. Never persisted to repo config.
 */
export interface GitHttpAuth {
  headers: Record<string, string>;
}

export function gitBasicAuthHeader(accessToken: string): GitHttpAuth {
  const basic = Buffer.from(`x-access-token:${accessToken}`, "utf8").toString(
    "base64",
  );
  return { headers: { Authorization: `Basic ${basic}` } };
}

export function noGitHttpAuth(): GitHttpAuth {
  return { headers: {} };
}
