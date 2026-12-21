import "server-only";

import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { isE2EHarnessEnabled } from "../e2e-harness";
import {
  createOctokit,
  mapGitHubRepo,
  octokitErrorMessage,
  parseOwnerRepo,
} from "./github";
import {
  createInstallationAccessToken,
  isGitHubAppConfigured,
} from "./github-app";
import type { GitHubRepoSummary } from "./github-types";

export type { GitHubRepoSummary } from "./github-types";

/** Always an installation token: short-lived and scoped to the App's repos. */
export async function resolveProjectGitHubToken(
  project: Project,
): Promise<string | null> {
  const installationId = project.github?.installationId;
  if (
    installationId != null &&
    Number.isFinite(installationId) &&
    isGitHubAppConfigured()
  ) {
    return createInstallationAccessToken(installationId);
  }

  if (isE2EHarnessEnabled()) {
    return process.env.E2E_GITHUB_TOKEN ?? "ghx_e2e_mock_check";
  }

  return null;
}

export async function fetchGitHubRepo(
  accessToken: string,
  fullName: string,
): Promise<GitHubRepoSummary> {
  const { owner, repo } = parseOwnerRepo(fullName);
  const octokit = createOctokit(accessToken);
  try {
    const { data } = await octokit.rest.repos.get({ owner, repo });
    return mapGitHubRepo(data);
  } catch (error) {
    throw new PublicError(
      octokitErrorMessage(error, `Could not load repository ${fullName}`),
      "connect",
    );
  }
}

export async function listBranchNames(project: Project): Promise<string[]> {
  try {
    const token = await resolveProjectGitHubToken(project);
    if (!token || !project.github) return [];
    const { owner, repo } = parseOwnerRepo(project.github.fullName);
    const octokit = createOctokit(token);
    const branches = await octokit.paginate(octokit.rest.repos.listBranches, {
      owner,
      repo,
      per_page: 100,
    });
    return branches.map((branch) => branch.name);
  } catch {
    return [];
  }
}

/** A typo would make every webhook for the project silently ignored. */
export async function assertBranchExists(
  accessToken: string,
  fullName: string,
  branch: string,
): Promise<void> {
  const { owner, repo } = parseOwnerRepo(fullName);
  try {
    await createOctokit(accessToken).rest.repos.getBranch({
      owner,
      repo,
      branch,
    });
  } catch (error) {
    const status =
      typeof error === "object" && error !== null && "status" in error
        ? (error as { status?: number }).status
        : undefined;
    if (status === 404) {
      throw new PublicError(
        `Branch "${branch}" does not exist in ${fullName}.`,
        "ref_not_found",
      );
    }
    throw new PublicError(
      octokitErrorMessage(error, "Could not verify the branch on GitHub."),
      "connect",
    );
  }
}
