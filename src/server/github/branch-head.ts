import "server-only";

import type { DeliveryProject } from "@complyloop/db/repo/projects";

import { createOctokit, octokitErrorStatus, parseOwnerRepo } from "./github";
import {
  createInstallationAccessToken,
  isGitHubAppConfigured,
} from "./github-app";

export async function trackedBranchHead(
  project: DeliveryProject,
): Promise<string | null> {
  const branch = project.trackedBranch ?? project.defaultBranch;
  if (
    !project.installationId ||
    !project.fullName ||
    !branch ||
    !isGitHubAppConfigured()
  ) {
    return null;
  }
  const octokit = createOctokit(
    await createInstallationAccessToken(project.installationId),
  );
  try {
    const { data } = await octokit.rest.repos.getBranch({
      ...parseOwnerRepo(project.fullName),
      branch,
    });
    return data.commit.sha;
  } catch (error) {
    // Deleted branch, or a repository the App no longer reaches.
    if (octokitErrorStatus(error) === 404) return null;
    throw error;
  }
}
