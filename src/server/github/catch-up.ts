import "server-only";

import {
  assessmentEnqueueLockKey,
  getDrizzle,
  withNamedPostgresAdvisoryLock,
} from "@complyloop/db/postgres";
import { listLatestAssessmentForProject } from "@complyloop/db/repo/assessments";
import {
  type DeliveryProject,
  listInstalledGithubProjects,
} from "@complyloop/db/repo/projects";

import {
  activeAssessmentJobForProject,
  enqueueAssessmentJob,
  latestWebhookJobRef,
} from "../assessment/assessment-jobs";
import { scheduleAssessmentDrain } from "../assessment/assessment-scheduler";
import { reportWarning } from "../observability";
import { createOctokit, octokitErrorStatus, parseOwnerRepo } from "./github";
import {
  createInstallationAccessToken,
  isGitHubAppConfigured,
} from "./github-app";

async function trackedBranchHead(
  project: DeliveryProject,
): Promise<string | null> {
  const branch = project.trackedBranch ?? project.defaultBranch;
  if (!project.installationId || !project.fullName || !branch) return null;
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

/** Queues the branch head when no job and no assessment ever saw it. */
async function catchUpProject(project: DeliveryProject): Promise<boolean> {
  // Read before the head: a push after this changes it, and the head read below may then be older.
  const refBefore = await latestWebhookJobRef(project.id);
  const head = await trackedBranchHead(project);
  if (!head) return false;
  return withNamedPostgresAdvisoryLock(
    await getDrizzle(),
    assessmentEnqueueLockKey(project.id),
    async (tx) => {
      if (await activeAssessmentJobForProject(project.id, tx)) return false;
      const [newestRef, [latest]] = [
        await latestWebhookJobRef(project.id, tx),
        await listLatestAssessmentForProject(tx, project.id),
      ];
      if (newestRef !== refBefore) return false;
      // Any state: a commit whose scan fails every time must not be queued again on each sweep.
      if (newestRef === head || latest?.sources?.gitHead === head) return false;
      // Never assessed: the first run is the user's to start.
      if (newestRef === null && !latest) return false;
      await enqueueAssessmentJob(
        {
          projectId: project.id,
          trigger: "webhook",
          idempotencyKey: `catch-up:${project.id}:${head}`,
          payload: { ref: head, eventName: "push" },
        },
        tx,
      );
      return true;
    },
  );
}

/** GitHub never redelivers a failed webhook on its own, so a lost push would stay unassessed. */
export async function sweepMissedPushes(): Promise<{
  checked: number;
  queued: number;
  failed: number;
}> {
  const outcome = { checked: 0, queued: 0, failed: 0 };
  if (!isGitHubAppConfigured()) return outcome;
  for (const project of await listInstalledGithubProjects(await getDrizzle())) {
    outcome.checked += 1;
    try {
      if (await catchUpProject(project)) outcome.queued += 1;
    } catch (error) {
      outcome.failed += 1;
      reportWarning("Could not check a project for missed pushes", {
        code: "catch_up_failed",
        projectId: project.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (outcome.queued > 0) await scheduleAssessmentDrain();
  return outcome;
}
