import "server-only";

import { createHash } from "node:crypto";

import { createAppAuth } from "@octokit/auth-app";
import type { Octokit } from "@octokit/rest";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { isProductionRuntime } from "@/auth-secret";

import { isE2EHarnessEnabled } from "../e2e-harness";
import { githubAppId, githubAppPrivateKey, githubAppSlug } from "../env";
import {
  createOctokit,
  filterReposByQuery,
  type GitHubRepoSummary,
  mapGitHubRepo,
  octokitErrorMessage,
  octokitErrorStatus,
  parseOwnerRepo,
} from "./github";

export function isGitHubAppConfigured(): boolean {
  return Boolean(githubAppId() && githubAppPrivateKey());
}

export function githubAppInstallUrl(): string | undefined {
  const slug = githubAppSlug();
  if (!slug) return undefined;
  return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
}

/** Customers must never grant broad OAuth scopes over their whole account. */
export function assertProductionGitHubApp(): void {
  if (isE2EHarnessEnabled()) return;
  if (!isProductionRuntime()) return;
  if (
    !process.env.AUTH_SECRET ||
    !process.env.AUTH_GITHUB_ID ||
    !process.env.AUTH_GITHUB_SECRET
  ) {
    return;
  }
  if (!isGitHubAppConfigured()) {
    throw new Error(
      "GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY are required in production when GitHub auth is configured (see docs/vercel.md).",
    );
  }
}

function normalizeGitHubAppPrivateKey(raw: string): string {
  return raw.replace(/\\n/g, "\n");
}

function appAuthOptions(): {
  appId: number;
  privateKey: string;
} {
  const appId = Number(githubAppId());
  const privateKey = normalizeGitHubAppPrivateKey(githubAppPrivateKey() ?? "");
  if (!Number.isFinite(appId) || !privateKey) {
    throw new Error("GitHub App credentials are incomplete.");
  }
  return { appId, privateKey };
}

let appAuth: { key: string; auth: ReturnType<typeof createAppAuth> } | null =
  null;

/** One per process: it keeps the tokens it was given. */
function sharedAppAuth(): ReturnType<typeof createAppAuth> {
  const options = appAuthOptions();
  const key = `${options.appId}:${options.privateKey}`;
  if (appAuth?.key !== key) appAuth = { key, auth: createAppAuth(options) };
  return appAuth.auth;
}

/** Tokens live an hour; a job may hold one for most of it. */
const MIN_TOKEN_LIFE_MS = 45 * 60_000;

export async function createInstallationAccessToken(
  installationId: number,
): Promise<string> {
  const auth = sharedAppAuth();
  const cached = await auth({ type: "installation", installationId });
  if (Date.parse(cached.expiresAt) - Date.now() >= MIN_TOKEN_LIFE_MS) {
    return cached.token;
  }
  const fresh = await auth({
    type: "installation",
    installationId,
    refresh: true,
  });
  return fresh.token;
}

async function listUserInstallationIds(octokit: Octokit): Promise<number[]> {
  const installations = await octokit.paginate(
    octokit.rest.apps.listInstallationsForAuthenticatedUser,
    { per_page: 100 },
  );
  return installations.map((installation) => installation.id);
}

/** One App-JWT call instead of listing every repo of every installation. */
async function repositoryInstallationId(
  fullName: string,
): Promise<number | undefined> {
  const { owner, repo } = parseOwnerRepo(fullName.trim());
  const { token } = await sharedAppAuth()({ type: "app" });
  try {
    const { data } = await createOctokit(token).rest.apps.getRepoInstallation({
      owner,
      repo,
    });
    return data.id;
  } catch (error) {
    if (octokitErrorStatus(error) === 404) return undefined;
    throw error;
  }
}

/**
 * The repo's installation must be one of the user's own. Call only after the user's own token has
 * shown they can push to the repo (`fetchRepo`): the App-side lookup reveals private repositories.
 */
export async function resolveUserInstallationForRepo(options: {
  userAccessToken: string;
  fullName: string;
  claimedInstallationId?: number;
}): Promise<number> {
  const octokit = createOctokit(options.userAccessToken);

  let installationIds: number[];
  try {
    installationIds = await listUserInstallationIds(octokit);
  } catch (error) {
    throw new PublicError(
      octokitErrorMessage(error, "GitHub App installation API error"),
      "connect",
    );
  }

  if (installationIds.length === 0) {
    throw new PublicError(
      "No GitHub App installations found for your account. Install the App on the target repos first.",
      "connect",
    );
  }

  const claimed = options.claimedInstallationId;
  if (
    claimed != null &&
    Number.isFinite(claimed) &&
    !installationIds.includes(claimed)
  ) {
    throw new PublicError(
      "That GitHub App installation is not available on your account.",
      "connect",
    );
  }

  let repoInstallationId: number | undefined;
  try {
    repoInstallationId = await repositoryInstallationId(options.fullName);
  } catch (error) {
    throw new PublicError(
      octokitErrorMessage(error, "GitHub App installation API error"),
      "connect",
    );
  }

  if (claimed != null && Number.isFinite(claimed)) {
    if (repoInstallationId === claimed) return claimed;
    throw new PublicError(
      `${options.fullName.trim()} is not accessible via the selected GitHub App installation.`,
      "connect",
    );
  }
  if (
    repoInstallationId !== undefined &&
    installationIds.includes(repoInstallationId)
  ) {
    return repoInstallationId;
  }
  throw new PublicError(
    `${options.fullName.trim()} is not available via your GitHub App installations. Install the App on that repository first.`,
    "connect",
  );
}

interface RepoListCacheEntry {
  expiresAt: number;
  repos: Promise<GitHubRepoSummary[]>;
}

const REPO_LIST_CACHE_TTL_MS = 30_000;
const REPO_LIST_CACHE_MAX = 200;
const repoListCache = new Map<string, RepoListCacheEntry>();

async function fetchInstallationRepos(
  userAccessToken: string,
): Promise<GitHubRepoSummary[]> {
  const octokit = createOctokit(userAccessToken);
  try {
    const installationIds = await listUserInstallationIds(octokit);
    const perInstallation = await Promise.all(
      installationIds.map(async (installationId) =>
        octokit
          .paginate(
            octokit.rest.apps.listInstallationReposForAuthenticatedUser,
            { installation_id: installationId, per_page: 100 },
          )
          .then((rows) =>
            rows.map((repo) => mapGitHubRepo(repo, installationId)),
          ),
      ),
    );
    return perInstallation.flat();
  } catch (error) {
    throw new PublicError(
      octokitErrorMessage(error, "GitHub App installation API error"),
      "connect",
    );
  }
}

/** The whole list, cached per user while in flight too: each keystroke filters it instead of refetching. */
function allInstallationRepos(
  userAccessToken: string,
): Promise<GitHubRepoSummary[]> {
  const key = createHash("sha256").update(userAccessToken).digest("hex");
  const cached = repoListCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.repos;

  const repos = fetchInstallationRepos(userAccessToken);
  if (repoListCache.size >= REPO_LIST_CACHE_MAX) repoListCache.clear();
  const entry = { expiresAt: Date.now() + REPO_LIST_CACHE_TTL_MS, repos };
  repoListCache.set(key, entry);
  repos.catch(() => {
    if (repoListCache.get(key) === entry) repoListCache.delete(key);
  });
  return repos;
}

export async function listReposViaInstallations(options: {
  userAccessToken: string;
  perPage?: number;
  page?: number;
  q?: string;
}): Promise<GitHubRepoSummary[]> {
  const perPage = Math.min(options.perPage ?? 50, 100);
  const page = Math.max(options.page ?? 1, 1);
  const offset = (page - 1) * perPage;
  const repos = await allInstallationRepos(options.userAccessToken);
  return filterReposByQuery(repos, options.q).slice(offset, offset + perPage);
}
