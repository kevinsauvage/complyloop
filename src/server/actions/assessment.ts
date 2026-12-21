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

/** `leaseExpiresAt` mirrors pg-boss expiry: the earlier of start + `expireInSeconds` and last heartbeat + `heartbeatSeconds`. */
function hasLiveLease(job: AssessmentJob, now: number): boolean {
  if (job.status !== "running" || !job.leaseExpiresAt) return false;
  const expiresAt = Date.parse(job.leaseExpiresAt);
  return Number.isFinite(expiresAt) && expiresAt > now;
}

/** Re-kicking a due job cannot duplicate work: the claim is serial per project. */
function isDueForDispatch(job: AssessmentJob, now: number): boolean {
  if (job.status !== "queued") return false;
  const availableAt = Date.parse(job.availableAt);
  return Number.isFinite(availableAt) && availableAt <= now;
}

/**
 * Enqueues and kicks the worker; the scan runs on the queue, outside the project write lock,
 * which the apply needs (holding it for minutes would deadlock).
 */
export async function runAssessmentAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { projectId } = parseForm(runAssessmentInput, formData);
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
        // Dispatchable but idle: re-kick; no second job is enqueued.
        after(() => scheduleAssessmentDrain());
        return "An assessment is already queued — kicked the worker to pick it up.";
      }
      if (alreadyActive.status === "running") {
        // Dead worker: release its job and drain now instead of waiting for the schedule.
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
    if (
      shouldDrainAssessmentJobsInline() &&
      process.env.NODE_ENV !== "development"
    ) {
      const message = await scheduleAssessmentDrain();
      refresh(...COMPLIANCE_LOOP_ROUTES);
      return message ?? "Assessment complete.";
    }
    // Never throws: a failed dispatch leaves the job for the 15-minute schedule.
    after(() => scheduleAssessmentDrain());
    refresh(...COMPLIANCE_LOOP_ROUTES);
    return "Assessment queued — the worker picks it up shortly.";
  });
}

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
      // Same transaction as its evidence: a cancel must not lack its audit record.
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
