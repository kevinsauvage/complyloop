import "server-only";

import { isE2EHarnessEnabled } from "../e2e-harness";
import { reportWarning } from "../observability";
import { pruneRateLimitBuckets } from "../rate-limit";
import { dispatchAssessmentWorker } from "./assessment-job-dispatch";
import type { AssessmentWorkerResult } from "./assessment-worker";

export type { AssessmentWorkerResult };

export const ASSESSMENT_DRAIN_DEFAULTS = {
  limit: 10,
  concurrency: 2,
  // The workflow's drain step gets 25 min; 20 leaves room to tear down.
  maxMs: 20 * 60_000,
} as const;

export interface AssessmentJobBatchOptions {
  limit: number;
  /** Claims are per-project exclusive in Postgres, so a pool is safe. */
  concurrency?: number;
  /** A claim is only made while budget remains; a started scan cannot be stopped. */
  deadlineAt?: number;
  /** Housekeeping runs once per drain: looping batches pass `false` after the first. */
  prune?: boolean;
}

/**
 * Request paths import this module, so everything reaching `runtime/scan` is
 * imported dynamically below: a static edge would pull Playwright into a Vercel
 * function.
 */
async function runSequential(
  runNext: () => Promise<AssessmentWorkerResult>,
  limit: number,
  deadlineAt: number | undefined,
): Promise<AssessmentWorkerResult[]> {
  const results: AssessmentWorkerResult[] = [];
  for (let index = 0; index < limit; index += 1) {
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) break;
    const result = await runNext();
    results.push(result);
    if (result.kind === "idle") break;
  }
  return results;
}

/**
 * Claims and runs ready jobs until the queue is idle or `limit` is reached.
 */
export async function runAssessmentJobBatch(
  optionsOrLimit: number | AssessmentJobBatchOptions,
): Promise<AssessmentWorkerResult[]> {
  const options =
    typeof optionsOrLimit === "number"
      ? { limit: optionsOrLimit }
      : optionsOrLimit;
  const limit = Math.max(1, options.limit);
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 1, limit));
  const deadlineAt = options.deadlineAt;

  if (options.prune !== false) {
    try {
      await pruneRateLimitBuckets();
      const { pruneWebhookDeliveryRows } =
        await import("@complyloop/db/repo/webhook-deliveries");
      // Same treatment for old assessments and (by FK cascade) their
      // bookkeeping rows; pg-boss deletes old jobs itself.
      const { prunePipelineRetention } =
        await import("@complyloop/db/repo/retention");
      const { getDrizzle } = await import("@complyloop/db/postgres");
      const drizzle = await getDrizzle();
      // Idempotency keys otherwise accumulate forever.
      await pruneWebhookDeliveryRows(drizzle, 10_000);
      await prunePipelineRetention(drizzle);
    } catch (error) {
      reportWarning("Batch prune failed.", {
        code: "batch_prune_failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // pg-boss maintenance: retries dead workers' jobs, deletes old ones.
    try {
      const { superviseAssessmentQueue } = await import("./assessment-jobs");
      await superviseAssessmentQueue();
    } catch (error) {
      reportWarning("Assessment queue maintenance failed.", {
        code: "assessment_queue_supervise_failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // Separate try: a failed prune must not keep a lapsed exception in force.
    try {
      const { expireLapsedExceptions } = await import("./exception-expiry");
      await expireLapsedExceptions();
    } catch (error) {
      reportWarning("Lapsed exception sweep failed.", {
        code: "exception_expiry_failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const { processNextAssessmentJob } = await import("./assessment-worker");
  if (concurrency === 1) {
    return runSequential(processNextAssessmentJob, limit, deadlineAt);
  }

  const results: AssessmentWorkerResult[] = [];
  let claimBudget = limit;
  let queueIdle = false;

  async function worker(): Promise<void> {
    while (!queueIdle && claimBudget > 0) {
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) return;
      claimBudget -= 1;
      const result = await processNextAssessmentJob();
      results.push(result);
      if (result.kind === "idle") {
        queueIdle = true;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

export function shouldDrainAssessmentJobsInline(): boolean {
  return process.env.NODE_ENV === "development" || isE2EHarnessEnabled();
}

export interface DrainAssessmentJobsResult {
  ran: number;
  failed: number;
  retrying: number;
  cancelled: number;
}

export async function drainQueue(
  options: AssessmentJobBatchOptions = {
    limit: ASSESSMENT_DRAIN_DEFAULTS.limit,
  },
): Promise<DrainAssessmentJobsResult> {
  const outcome: DrainAssessmentJobsResult = {
    ran: 0,
    failed: 0,
    retrying: 0,
    cancelled: 0,
  };
  for (const result of await runAssessmentJobBatch(options)) {
    if (result.kind === "succeeded") outcome.ran += 1;
    else if (result.kind === "failed") outcome.failed += 1;
    else if (result.kind === "retrying") outcome.retrying += 1;
    else if (result.kind === "cancelled") outcome.cancelled += 1;
  }
  return outcome;
}

export async function drainAssessmentJobsInline(): Promise<string> {
  const outcome = await drainQueue();
  if (outcome.ran > 0) {
    return "Assessment complete.";
  }
  if (outcome.cancelled > 0) {
    return "Assessment cancelled.";
  }
  if (outcome.failed > 0 && outcome.retrying > 0) {
    return `${outcome.failed} assessment job${outcome.failed === 1 ? "" : "s"} failed and ${outcome.retrying} will retry.`;
  }
  if (outcome.failed > 0) {
    return `${outcome.failed} assessment job${outcome.failed === 1 ? "" : "s"} failed. Check the server logs for details.`;
  }
  if (outcome.retrying > 0) {
    return "Assessment hit an error and will retry automatically.";
  }
  return "No assessment jobs were ready to run.";
}

/**
 * Scheduler for the queued path (call inside `after()`). Never throws: a
 * rejected dispatch leaves the job queued for the executor's 15-min backstop.
 * Inline drains return the user-facing message; production returns `undefined`
 * so the caller shows the "queued" copy.
 */
export async function scheduleAssessmentDrain(): Promise<string | undefined> {
  if (shouldDrainAssessmentJobsInline()) {
    return drainAssessmentJobsInline();
  }
  await dispatchAssessmentWorker();
  return undefined;
}
