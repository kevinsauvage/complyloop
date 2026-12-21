import "server-only";

import {
  appRepoFullName,
  vercelGitRepoOwner,
  vercelGitRepoSlug,
  workerDispatchToken,
} from "../env";
import { reportWarning } from "../observability";

export const ASSESSMENT_DRAIN_EVENT_TYPE = "assessment-drain";

/** Runs inside `after()`: a hung socket must not hold the task. */
const DISPATCH_TIMEOUT_MS = 15_000;

function appRepo(): { owner: string; repo: string } | null {
  const full = appRepoFullName();
  if (full) {
    const [owner, repo] = full.split("/");
    if (owner?.trim() && repo?.trim()) {
      return { owner: owner.trim(), repo: repo.trim() };
    }
  }
  const owner = vercelGitRepoOwner();
  const repo = vercelGitRepoSlug();
  return owner && repo ? { owner, repo } : null;
}

/** Never throws or logs the token; a failed dispatch waits for the 15-minute schedule. */
export async function dispatchAssessmentWorker(): Promise<boolean> {
  try {
    const token = workerDispatchToken();
    const repo = appRepo();
    if (!token || !repo) return false;
    const response = await fetch(
      `https://api.github.com/repos/${repo.owner}/${repo.repo}/dispatches`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({ event_type: ASSESSMENT_DRAIN_EVENT_TYPE }),
        signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
      },
    );
    if (response.status === 204) return true;
    throw new Error(`dispatch responded ${response.status}.`);
  } catch (error) {
    reportWarning("assessment worker dispatch failed", {
      code: "assessment_worker_dispatch_failed",
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
