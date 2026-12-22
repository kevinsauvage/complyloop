import "server-only";

import { getDrizzle } from "@complyloop/db/postgres";
import { nextClaimableAssessmentJobDelayMs } from "@complyloop/db/repo/assessment-jobs";

import { releaseInFlightAssessmentJobs } from "./assessment-job-lease";
import {
  type AssessmentWorkerResult,
  runAssessmentJobBatch,
} from "./assessment-scheduler";

/** Timers can fire a little early against the database clock. */
const RETRY_MARGIN_MS = 500;

async function sleepUntilNextJob(deadline: number): Promise<boolean> {
  const delay = await nextClaimableAssessmentJobDelayMs(await getDrizzle());
  if (delay === null) return false;
  const wait = delay + RETRY_MARGIN_MS;
  if (Date.now() + wait >= deadline) return false;
  await new Promise((resolve) => setTimeout(resolve, wait));
  return true;
}

export interface DrainOutcome {
  results: AssessmentWorkerResult[];
  batches: number;
  budgetExhausted: boolean;
}

/**
 * Batch after batch until the queue is idle or the budget is spent. A failed scan backs off for
 * seconds, and workers racing for one project can all come back idle with its job still waiting.
 * Wait for both here: nothing else dispatches a worker for them.
 */
export async function drainUntilIdle(options: {
  limit: number;
  concurrency: number;
  maxMs: number;
}): Promise<DrainOutcome> {
  const { limit, concurrency, maxMs } = options;
  const deadline = Date.now() + maxMs;
  const results: AssessmentWorkerResult[] = [];
  let batches = 0;
  try {
    for (;;) {
      const batch = await runAssessmentJobBatch({
        limit,
        concurrency,
        deadlineAt: deadline,
        prune: batches === 0,
      });
      batches += 1;
      results.push(...batch);
      if (Date.now() >= deadline) {
        return { results, batches, budgetExhausted: true };
      }
      // The last claim decides: an earlier idle one can predate a job that has since become claimable.
      const last = batch.at(-1);
      const idle = last === undefined || last.kind === "idle";
      if (idle && !(await sleepUntilNextJob(deadline))) {
        return { results, batches, budgetExhausted: false };
      }
    }
  } catch (error) {
    // Another scan of this process may still hold its job.
    await releaseInFlightAssessmentJobs(
      `Worker stopped: ${error instanceof Error ? error.message : String(error)}`,
    ).catch(() => 0);
    throw error;
  }
}
