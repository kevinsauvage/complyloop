import "server-only";

import type { JobAttempt } from "pg-boss";

import { ASSESSMENT_QUEUE, createJobQueue } from "@complyloop/db/job-queue";
import { getDrizzle } from "@complyloop/db/postgres";
import {
  exhaustAssessmentJobRetries,
  findAssessmentJobById,
  stampAssessmentJobStage,
} from "@complyloop/db/repo/assessment-jobs";

import {
  type AssessmentJob,
  type AssessmentJobStage,
} from "@/core/assessment/assessment-jobs";

import { reportWarning } from "../observability";
import { redactSecrets } from "../redact";
import { isJobPayloadWellFormed, jobFromRow } from "./assessment-jobs";

/** Also how fast a cancelled scan stops; the queue's own limit is the 15-minute `heartbeatSeconds`. */
export const ASSESSMENT_JOB_HEARTBEAT_MS = 20_000;

async function queue() {
  return createJobQueue(await getDrizzle());
}

/** Settles only the attempt this worker fetched, never a later retry of it. */
function attemptOf(job: { id: string; attempts: number }): JobAttempt {
  return { id: job.id, retryCount: Math.max(0, job.attempts - 1) };
}

/** A malformed job is failed for good so it cannot end a drain that has other work. */
export async function claimNextAssessmentJob(): Promise<AssessmentJob | null> {
  const boss = await queue();
  const drizzle = await getDrizzle();
  for (;;) {
    const [fetched] = await boss.fetch(ASSESSMENT_QUEUE, {
      batchSize: 1,
      groupConcurrency: 1,
    });
    if (!fetched) return null;
    const row = await findAssessmentJobById(drizzle, fetched.id);
    if (!row) continue;
    if (isJobPayloadWellFormed(row.payload)) {
      inFlightJobs.set(row.id, attemptOf(row));
      return jobFromRow(row);
    }
    // Fail closed: lenient parsing would scan a corrupt job as authoritative.
    await exhaustAssessmentJobRetries(drizzle, row.id);
    await boss.fail(ASSESSMENT_QUEUE, attemptOf(row), {
      message: "Malformed job payload; refusing to scan.",
    });
  }
}

/** Stored in the job and in insert-only evidence: redact before cutting, or half a token survives. */
export function storedJobError(message: string): string {
  return redactSecrets(message).slice(0, 500);
}

/** Handed back on a fatal crash instead of staying active until the heartbeat lapses. */
const inFlightJobs = new Map<string, JobAttempt>();

export async function releaseInFlightAssessmentJobs(
  reason: string,
): Promise<number> {
  const attempts = [...inFlightJobs.values()];
  if (attempts.length === 0) return 0;
  const { affected } = await (
    await queue()
  ).fail(ASSESSMENT_QUEUE, attempts, { message: storedJobError(reason) });
  inFlightJobs.clear();
  return affected;
}

function reportStaleLease(jobId: string): void {
  reportWarning("Stale lease write rejected for assessment job", {
    code: "assessment_job_stale_lease",
    jobId,
  });
}

export async function completeAssessmentJob(job: AssessmentJob): Promise<void> {
  const { affected } = await (
    await queue()
  ).complete(ASSESSMENT_QUEUE, attemptOf(job));
  inFlightJobs.delete(job.id);
  if (affected === 0) reportStaleLease(job.id);
}

/** `cancelled`: the job already left this worker's hands, so there is no failure to record. */
export async function failAssessmentJob(
  job: AssessmentJob,
  error: unknown,
): Promise<"failed" | "queued" | "cancelled"> {
  const message =
    error instanceof Error ? error.message : "Assessment job failed.";
  const { affected } = await (
    await queue()
  ).fail(ASSESSMENT_QUEUE, attemptOf(job), {
    message: storedJobError(message),
  });
  inFlightJobs.delete(job.id);
  if (affected === 0) {
    reportStaleLease(job.id);
    return "cancelled";
  }
  return job.attempts >= job.maxAttempts ? "failed" : "queued";
}

/** A re-claim by another worker fences this one out. False: stop, neither complete nor fail. */
export async function touchAssessmentJob(job: {
  id: string;
  attempts: number;
}): Promise<boolean> {
  const { affected } = await (
    await queue()
  ).touch(ASSESSMENT_QUEUE, attemptOf(job));
  return affected > 0;
}

/** Never throws or touches non-`running` jobs; the last stage doubles as the crash marker. */
export async function updateAssessmentJobStage(
  jobId: string,
  stage: AssessmentJobStage,
): Promise<boolean> {
  try {
    return await stampAssessmentJobStage(
      await getDrizzle(),
      jobId,
      stage,
      new Date().toISOString(),
    );
  } catch (error) {
    reportWarning("Assessment job stage update failed", {
      code: "assessment_job_stage_update_failed",
      jobId,
      stage,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
