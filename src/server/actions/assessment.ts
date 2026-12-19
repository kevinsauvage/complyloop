"use server";

import { after } from "next/server";
import { z } from "zod";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { insertEvidence } from "@complyloop/db/repo/evidence";
import { getAiReviewById } from "@complyloop/db/repo/requirement-ai-reviews";

import type { ActionState } from "@/core/actions/action-state";
import {
  entityIdSchema,
  parseForm,
  requiredField,
} from "@/core/actions/validate";

import { runAction } from "../action-state";
import {
  activeAssessmentJobForProject,
  type AssessmentJob,
  cancelAssessmentJob,
  enqueueAssessmentJob,
  superviseAssessmentQueue,
} from "../assessment/assessment-jobs";
import {
  scheduleAssessmentDrain,
  shouldDrainAssessmentJobsInline,
} from "../assessment/assessment-scheduler";
import { failReviewInTx } from "../assessment/review-state";
import { assertAssessRateLimit } from "../rate-limit";
import { withProjectTx } from "../workspace/workspace-write";
import { COMPLIANCE_LOOP_ROUTES } from "./refresh-routes";
import { refresh } from "./shared";

const runAssessmentInput = z.object({
  projectId: requiredField("Unknown project."),
});

const cancelAssessmentJobInput = z.object({
  projectId: requiredField("Unknown project."),
  jobId: entityIdSchema,
});

/**
 * A `running` job whose heartbeat lapsed is a dead worker, not an active
 * scan: the worker touches its job every 5 minutes against a 15-minute
 * heartbeat window, so a lapsed one means no worker is coming back.
 */
function hasLiveLease(job: AssessmentJob, now: number): boolean {
  if (job.status !== "running" || !job.leaseExpiresAt) return false;
  const expiresAt = Date.parse(job.leaseExpiresAt);
  return Number.isFinite(expiresAt) && expiresAt > now;
}

/**
 * A `queued` job past its `availableAt` is dispatchable right now (a
 * just-recovered lease lands here with `availableAt: now`). Kicking the
 * worker for it cannot duplicate work — the serial-per-project claim still
 * runs one assessment at a time. A job in backoff (`availableAt` in the
 * future) is left alone so a re-kick cannot boot a runner for nothing.
 */
function isDueForDispatch(job: AssessmentJob, now: number): boolean {
  if (job.status !== "queued") return false;
  const availableAt = Date.parse(job.availableAt);
  return Number.isFinite(availableAt) && availableAt <= now;
}

/**
 * Queues a manual assessment and kicks the worker without waiting for it.
 *
 * The click resolves in well under a second with "queued" copy while the
 * scan itself runs wherever the queue drains: inline in the same request on
 * the dev/e2e path (local Playwright, no function timeout), or on the
 * GitHub Actions executor on production via `after()` dispatch (its 15-min
 * schedule is the backstop for failed dispatches). The previous direct behavior — scanning inside this
 * action — timed out the dashboard function on Vercel (300s) and left
 * stranded `running` rows; the queue has lease recovery instead.
 *
 * The scan therefore runs *outside* the project write lock — holding
 * `project-write:{id}` for minutes would deadlock the apply that takes the
 * same lock. Progress is visible in the Assessments tab, which
 * polls `queued`/`running` jobs every 3s and refreshes on completion.
 *
 * Webhooks share this queued path: GitHub requires a 2xx in seconds, so
 * their scans cannot run inside the delivery request either.
 */
export async function runAssessmentAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { projectId } = parseForm(runAssessmentInput, formData);
    // One short write (permission + rate limit + enqueue + evidence, all
    // under the project lock), then the drain happens outside it.
    const context: {
      job: AssessmentJob | null;
      alreadyActive: AssessmentJob | null;
    } = {
      job: null,
      alreadyActive: null,
    };
    await withProjectTx(projectId, "project.assess", async (ctx) => {
      if (ctx.userId) await assertAssessRateLimit(ctx.userId, ctx.tx);
      const active = await activeAssessmentJobForProject(
        ctx.project.id,
        ctx.tx,
      );
      if (active) {
        context.alreadyActive = active;
        return;
      }
      const job = await enqueueAssessmentJob(
        {
          projectId: ctx.project.id,
          trigger: "manual",
          requestedByUserId: ctx.userId,
        },
        ctx.tx,
      );
      context.job = job;
      await insertEvidence(ctx.tx, {
        kind: "assessment_job",
        summary: `Assessment job ${job.id} queued for "${ctx.project.name}"`,
        projectId: ctx.project.id,
        detail: { phase: "queued", jobId: job.id, trigger: "manual" },
        actor: ctx.actor,
      });
    });

    const alreadyActive = context.alreadyActive;
    if (alreadyActive) {
      refresh(...COMPLIANCE_LOOP_ROUTES);
      const now = Date.now();
      if (hasLiveLease(alreadyActive, now)) {
        return "An assessment is already running.";
      }
      if (isDueForDispatch(alreadyActive, now)) {
        // Dispatchable but idle: the first kick failed or the lease was just
        // recovered above. Re-kick instead of returning silently — no second
        // job is enqueued, so scans cannot stack behind the serial claim.
        after(() => scheduleAssessmentDrain());
        return "An assessment is already queued — kicked the worker to pick it up.";
      }
      if (alreadyActive.status === "running") {
        // Dead worker: hand its job back to the queue and kick a drain now
        // instead of waiting for the 15-minute schedule.
        after(async () => {
          await superviseAssessmentQueue();
          await scheduleAssessmentDrain();
        });
        return "The last assessment's worker stopped responding — restarting it.";
      }
      return "An assessment is already queued.";
    }

    const job = context.job;
    if (!job) throw new PublicError("Could not queue the assessment.");
    // Dev drains in `after()` below, so the page can show the run while it runs.
    if (
      shouldDrainAssessmentJobsInline() &&
      process.env.NODE_ENV !== "development"
    ) {
      // e2e: wait, and report the real outcome.
      const message = await scheduleAssessmentDrain();
      refresh(...COMPLIANCE_LOOP_ROUTES);
      return message ?? "Assessment complete.";
    }
    // Kick the worker (in dev: scan) after responding. Never throws — a failed
    // dispatch leaves the job queued for the executor's 15-min schedule,
    // which reclaims it via lease recovery.
    after(() => scheduleAssessmentDrain());
    refresh(...COMPLIANCE_LOOP_ROUTES);
    return "Assessment queued — the worker picks it up shortly.";
  });
}

/**
 * Cancels a `queued`/`running` assessment job for the active project. A
 * running scan stops at the next lease heartbeat and saves nothing; terminal
 * jobs (or another project's jobs) cannot be touched.
 */
export async function cancelAssessmentJobAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { projectId, jobId } = parseForm(
      cancelAssessmentJobInput,
      formData,
      "Invalid assessment job.",
    );
    await withProjectTx(projectId, "project.assess", async (ctx) => {
      // Same transaction as its evidence: a failed evidence write must not
      // leave a cancelled job with no audit record.
      const cancelled = await cancelAssessmentJob(
        { projectId: ctx.project.id, jobId },
        ctx.tx,
      );
      if (!cancelled) {
        throw new PublicError("That assessment job already finished.");
      }
      const reviewId = cancelled.payload.reviewId;
      if (cancelled.trigger === "review_requirement" && reviewId) {
        const review = await getAiReviewById(ctx.tx, reviewId, {
          forUpdate: true,
        });
        if (
          review?.projectId === ctx.project.id &&
          review.status === "queued"
        ) {
          await failReviewInTx(ctx.tx, review, "The review was cancelled.");
        }
      }
      await insertEvidence(ctx.tx, {
        kind: "assessment_job",
        summary: `Assessment job ${cancelled.id} cancelled for "${ctx.project.name}"`,
        projectId: ctx.project.id,
        detail: {
          phase: "cancelled",
          jobId: cancelled.id,
          trigger: cancelled.trigger,
        },
        actor: ctx.actor,
      });
    });
    refresh(...COMPLIANCE_LOOP_ROUTES);
    return "Assessment cancelled.";
  });
}
