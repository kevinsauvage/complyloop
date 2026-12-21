/**
 * Facade for GitHub operations. Must stay worker-bundle-safe (no `next/*`), so the request-scoped
 * token vault (`access-token.ts`) stays a leaf imported directly.
 */
import "server-only";

import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { type ChangedPath, compareCommitFiles } from "./compare";
import { fetchGitHubRepo, resolveProjectGitHubToken } from "./github-access";
import { assertBranchExists } from "./github-access";
import {
  createInstallationAccessToken,
  githubAppInstallUrl,
  isGitHubAppConfigured,
  listReposViaInstallations,
  resolveUserInstallationForRepo,
} from "./github-app";
import type { GitHubRepoSummary } from "./github-types";
import { preparePullRequest } from "./pr";

export type { GitHubRepoSummary };
export { assertBranchExists, isGitHubAppConfigured };
export { createInstallationAccessToken, resolveUserInstallationForRepo };

export { resolveProjectGitHubToken as getProjectToken };

export async function requireProjectRepoAccess(
  project: Project,
): Promise<{ fullName: string; accessToken: string }> {
  const fullName = project.github?.fullName;
  if (!fullName) {
    throw new PublicError(
      "Project has no GitHub repository metadata.",
      "connect",
    );
  }
  const accessToken = await resolveProjectGitHubToken(project);
  if (!accessToken) {
    throw new PublicError(
      project.github?.installationId
        ? "Could not mint a GitHub App installation token for this repository."
        : "This project is not connected via the GitHub App. Reconnect it from Settings.",
      "connect",
    );
  }
  return { fullName, accessToken };
}

export { githubAppInstallUrl };

export function listAvailableRepos(options: {
  accessToken: string;
  perPage?: number;
  page?: number;
  q?: string;
}): Promise<GitHubRepoSummary[]> {
  return listReposViaInstallations({
    userAccessToken: options.accessToken,
    perPage: options.perPage,
    page: options.page,
    q: options.q,
  });
}

export { fetchGitHubRepo as fetchRepo };

/** `null` means "scan the whole tree". */
export async function compareProjectCommits(
  project: Project,
  base: string,
  head: string,
): Promise<ChangedPath[] | null> {
  const fullName = project.github?.fullName;
  if (!fullName) return null;
  // A token failure is one more "cannot compare": scan the whole tree.
  const accessToken = await resolveProjectGitHubToken(project).catch(
    () => null,
  );
  if (!accessToken) return null;
  return compareCommitFiles({ fullName, accessToken, base, head });
}

export { preparePullRequest as createProjectPullRequest };
