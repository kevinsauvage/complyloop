import "server-only";

import { Octokit } from "@octokit/rest";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { isE2EHarnessEnabled } from "../e2e-harness";
import { githubApiBaseUrl } from "../env";
import { redactSecrets } from "../redact";
import type { GitHubRepoSummary } from "./github-types";

export type { GitHubRepoSummary } from "./github-types";

/** Bound every GitHub REST call so a stalled upstream cannot hang a handler. */
const GITHUB_REQUEST_TIMEOUT_MS = 15_000;

export function createOctokit(accessToken: string): Octokit {
  return new Octokit({
    auth: accessToken,
    userAgent: "ComplyLoop",
    request: { timeout: GITHUB_REQUEST_TIMEOUT_MS },
    ...(githubApiBaseUrl() ? { baseUrl: githubApiBaseUrl() } : {}),
  });
}

export function octokitErrorStatus(error: unknown): number | undefined {
  return typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status: unknown }).status === "number"
    ? (error as { status: number }).status
    : undefined;
}

export function octokitErrorMessage(error: unknown, fallback: string): string {
  const status = octokitErrorStatus(error);
  if (status !== undefined && error && typeof error === "object") {
    const message =
      "message" in error &&
      typeof (error as { message: unknown }).message === "string"
        ? (error as { message: string }).message
        : fallback;
    return `${fallback} (${status}): ${message.slice(0, 300)}`;
  }
  if (error instanceof Error)
    return `${fallback}: ${error.message.slice(0, 300)}`;
  return fallback;
}

type GitHubRepoApiShape = {
  id: number;
  full_name: string;
  name: string;
  description: string | null;
  private: boolean;
  default_branch?: string | null;
  updated_at?: string | null;
  html_url: string;
  clone_url: string;
  /** GitHub omits it for some installation listings: absent reads as "cannot push". */
  permissions?: {
    admin?: boolean;
    maintain?: boolean;
    push?: boolean;
    pull?: boolean;
    triage?: boolean;
  } | null;
};

export function mapGitHubRepo(
  repo: GitHubRepoApiShape,
  installationId?: number,
): GitHubRepoSummary {
  return {
    id: repo.id,
    fullName: repo.full_name,
    name: repo.name,
    description: repo.description,
    private: repo.private,
    defaultBranch: repo.default_branch ?? "main",
    updatedAt: repo.updated_at ?? "",
    htmlUrl: repo.html_url,
    cloneUrl: repo.clone_url,
    canPush:
      repo.permissions?.push === true || repo.permissions?.admin === true,
    ...(installationId != null ? { installationId } : {}),
  };
}

export function filterReposByQuery(
  repos: GitHubRepoSummary[],
  q: string | undefined,
): GitHubRepoSummary[] {
  const needle = q?.trim().toLowerCase();
  if (!needle) return repos;
  return repos.filter(
    (repo) =>
      repo.fullName.toLowerCase().includes(needle) ||
      (repo.description?.toLowerCase().includes(needle) ?? false),
  );
}

export function parseOwnerRepo(fullName: string): {
  owner: string;
  repo: string;
} {
  const [owner, repo] = fullName.split("/");
  if (!owner || !repo) {
    throw new PublicError(
      `Invalid repository full name: ${fullName}`,
      "connect",
    );
  }
  return { owner, repo };
}

export function githubPublicCloneUrl(fullName: string): string {
  const { owner, repo } = parseOwnerRepo(fullName);
  return `https://github.com/${owner}/${repo}.git`;
}

/** Git echoes the remote URL on failure, which would leak the clone token. */
export function redactCloneUrl(text: string): string {
  return redactSecrets(text);
}

export function normalizeGitHubFullName(fullName: string): string {
  return fullName.trim().toLowerCase();
}

export type GitHubUserLookup =
  | { status: "found"; login: string; id: string }
  | { status: "not-found" }
  | { status: "unverifiable" };

/** Invites bind to the id, not the recyclable login. `unverifiable` means "cannot invite now". */
export async function lookupGitHubUser(
  accessToken: string,
  login: string,
): Promise<GitHubUserLookup> {
  if (isE2EHarnessEnabled()) {
    const normalized = login.trim().replace(/^@/, "");
    return { status: "found", login: normalized, id: `e2e-${normalized}` };
  }
  const octokit = createOctokit(accessToken);
  try {
    const { data } = await octokit.rest.users.getByUsername({
      username: login.trim().replace(/^@/, ""),
    });
    return { status: "found", login: data.login, id: String(data.id) };
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "status" in error &&
      (error as { status: unknown }).status === 404
    ) {
      return { status: "not-found" };
    }
    return { status: "unverifiable" };
  }
}
