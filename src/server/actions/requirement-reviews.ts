"use server";

import { after } from "next/server";
import { z } from "zod";

import {
  REVIEW_CRITERIA,
  reviewCriterionFor,
} from "@complyloop/analysis-core/catalog/rgaa/review-criteria";
import {
  AI_REVIEW_FEATURE_ID,
  type RequirementAiReview,
} from "@complyloop/analysis-core/contract/ai-review";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { findAssessmentJobById } from "@complyloop/db/repo/assessment-jobs";
import { listLatestAssessmentForProject } from "@complyloop/db/repo/assessments";
import {
  insertEvidence,
  insertEvidenceRecords,
} from "@complyloop/db/repo/evidence";
import {
  getAiReviewById,
  insertAiReview,
  listAiReviewsForRequirement,
  updateAiReview,
} from "@complyloop/db/repo/requirement-ai-reviews";
import {
  getRequirementById,
  listRequirementsForControls,
  upsertRequirements,
} from "@complyloop/db/repo/requirements";

import type { ActionState } from "@/core/actions/action-state";
import {
  parseEntityId,
  parseForm,
  requiredField,
} from "@/core/actions/validate";

import { runAction } from "../action-state";
import { aiStatusForOrg } from "../ai/ai-config";
import { enqueueAssessmentJob } from "../assessment/assessment-jobs";
import { scheduleAssessmentDrain } from "../assessment/assessment-scheduler";
import { refreshRequirementsForControls } from "../assessment/assessment-status";
import { recordHumanPass } from "../assessment/human-pass";
import {
  createHumanReviewFinding,
  resolveOpenHumanReviewFindings,
} from "../assessment/human-review-findings";
import { failReviewInTx } from "../assessment/review-state";
import { assertAiReviewRateLimit } from "../rate-limit";
import { controlById } from "../workspace/control";
import { controlsInScope } from "../workspace/project-scope";
import { requireAiReview } from "../workspace/workspace";
import { withProjectTx } from "../workspace/workspace-write";
import { projectIdForRequirement } from "./define-action";
import { COMPLIANCE_LOOP_ROUTES } from "./refresh-routes";
import { refresh } from "./shared";

type Tx = Parameters<Parameters<typeof withProjectTx>[2]>[0];

const NEEDS_SITE_MESSAGE =
  "Set a live site URL on the project to draft a review.";
const NEEDS_OWN_KEY_MESSAGE =
  "AI reviews need your organization's own AI key. An organization admin can add it under Organization → AI.";

async function queueReview(
  ctx: Tx,
  requirementId: string,
  controlId: string,
): Promise<RequirementAiReview | null> {
  const existing = await listAiReviewsForRequirement(
    ctx.tx,
    ctx.project.id,
    requirementId,
    5,
  );
  for (const review of existing) {
    if (review.status !== "queued") continue;
    const job = review.jobId
      ? await findAssessmentJobById(ctx.tx, review.jobId)
      : undefined;
    if (job && (job.status === "queued" || job.status === "running")) {
      return null;
    }
    await failReviewInTx(
      ctx.tx,
      review,
      "The review job ended before a draft was made.",
    );
  }
  if (ctx.userId) await assertAiReviewRateLimit(ctx.userId, ctx.tx);
  const review: RequirementAiReview = {
    id: crypto.randomUUID(),
    projectId: ctx.project.id,
    requirementId,
    controlId,
    status: "queued",
    featureId: AI_REVIEW_FEATURE_ID,
    createdAt: new Date().toISOString(),
    requestedBy: ctx.actor,
  };
  await insertAiReview(ctx.tx, review);
  const job = await enqueueAssessmentJob(
    {
      projectId: ctx.project.id,
      trigger: "review_requirement",
      requestedByUserId: ctx.userId,
      payload: { reviewId: review.id },
    },
    ctx.tx,
  );
  await updateAiReview(ctx.tx, { ...review, jobId: job.id });
  await insertEvidence(ctx.tx, {
    kind: "requirement_ai_review",
    summary: `AI review requested for ${controlById(controlId).code}`,
    projectId: ctx.project.id,
    controlId,
    detail: { event: "requested", reviewId: review.id, jobId: job.id },
    actor: ctx.actor,
  });
  return review;
}

async function assertCanDraft(ctx: Tx): Promise<void> {
  if (!ctx.project.runtimeBaseUrl?.trim()) {
    throw new PublicError(NEEDS_SITE_MESSAGE);
  }
  const ai = await aiStatusForOrg(ctx.project.orgId, ctx.tx);
  if (!ai.available || ai.source !== "org") {
    throw new PublicError(NEEDS_OWN_KEY_MESSAGE);
  }
}

function afterQueue(message: string): string {
  after(() => scheduleAssessmentDrain());
  refresh(...COMPLIANCE_LOOP_ROUTES);
  return message;
}

export async function requestRequirementReviewAction(
  requirementIdRaw: string,
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  void _previous;
  void _formData;
  return runAction(async () => {
    const requirementId = parseEntityId(requirementIdRaw);
    const projectId = await projectIdForRequirement(requirementId);
    await withProjectTx(projectId, "project.decide", async (ctx) => {
      const requirement = await getRequirementById(ctx.tx, requirementId);
      if (requirement?.projectId !== ctx.project.id) {
        throw new PublicError("Unknown requirement.");
      }
      if (!reviewCriterionFor(requirement.controlId)) {
        throw new PublicError("This requirement can't be reviewed by AI.");
      }
      await assertCanDraft(ctx);
      const queued = await queueReview(
        ctx,
        requirementId,
        requirement.controlId,
      );
      if (!queued) throw new PublicError("A review is already being drafted.");
    });
    return afterQueue(
      "Review queued. The draft appears here when the worker finishes.",
    );
  });
}

export async function requestOpenReviewsAction(
  projectIdRaw: string,
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  void _previous;
  void _formData;
  return runAction(async () => {
    const projectId = parseEntityId(projectIdRaw);
    let count = 0;
    await withProjectTx(projectId, "project.decide", async (ctx) => {
      await assertCanDraft(ctx);
      const rows = await listRequirementsForControls(
        ctx.tx,
        ctx.project.id,
        REVIEW_CRITERIA.map((criterion) => criterion.controlId),
      );
      const inScope = new Set(
        controlsInScope(ctx.project).map((control) => control.id),
      );
      for (const requirement of rows) {
        if (!inScope.has(requirement.controlId)) continue;
        if (
          requirement.status === "passed" ||
          requirement.status === "not_applicable"
        ) {
          continue;
        }
        if (requirement.exception) continue;
        const [latest] = await listAiReviewsForRequirement(
          ctx.tx,
          ctx.project.id,
          requirement.id,
          1,
        );
        if (latest?.status === "ready") continue;
        if (await queueReview(ctx, requirement.id, requirement.controlId)) {
          count += 1;
        }
      }
    });
    if (count === 0)
      throw new PublicError("No open requirement needs a draft.");
    return afterQueue(`${count} reviews queued.`);
  });
}

const decisionInput = z.object({
  decision: z.enum(["accept", "reject"], { error: "Choose accept or reject." }),
  note: requiredField("Add a note with your own judgment.", 2000),
});

export async function decideRequirementReviewAction(
  reviewIdRaw: string,
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  void _previous;
  return runAction(async () => {
    const reviewId = parseEntityId(reviewIdRaw);
    const { decision, note } = parseForm(decisionInput, formData);
    const preview = await requireAiReview(reviewId);

    await withProjectTx(preview.projectId, "project.decide", async (ctx) => {
      const review = await getAiReviewById(ctx.tx, reviewId, {
        forUpdate: true,
      });
      if (review?.projectId !== ctx.project.id) {
        throw new PublicError("Unknown review.");
      }
      if (review.status !== "ready") {
        throw new PublicError("This review was already decided or replaced.");
      }
      const control = controlById(review.controlId);
      const decided = async (status: "accepted" | "rejected") => {
        await updateAiReview(ctx.tx, {
          ...review,
          status,
          decidedBy: ctx.actor,
          decidedAt: new Date().toISOString(),
          decisionNote: note,
        });
        await insertEvidence(ctx.tx, {
          kind: "requirement_ai_review",
          summary: `AI review of ${control.code} ${status}: ${note}`,
          projectId: ctx.project.id,
          controlId: review.controlId,
          detail: {
            event: status,
            reviewId,
            model: review.model,
            verdict: review.verdict,
            note,
          },
          actor: ctx.actor,
        });
      };

      if (decision === "reject") {
        await decided("rejected");
        return;
      }

      if (review.verdict !== "looks_ok" && review.verdict !== "looks_wrong") {
        throw new PublicError("An unsure review can only be rejected.");
      }
      if (control.checkId !== null) {
        throw new PublicError(
          "Only manual requirements can be decided from a review.",
        );
      }
      const requirement = await getRequirementById(
        ctx.tx,
        review.requirementId,
      );
      if (requirement?.projectId !== ctx.project.id) {
        throw new PublicError("Unknown requirement.");
      }

      if (review.verdict === "looks_wrong" && requirement.exception) {
        throw new PublicError(
          "This requirement has a documented exception. Remove it before raising a finding.",
        );
      }

      if (review.verdict === "looks_ok") {
        await recordHumanPass(ctx.tx, {
          requirement,
          control,
          note,
          actor: ctx.actor,
          aiReview: { id: reviewId, model: review.model },
        });
        await decided("accepted");
        return;
      }

      const [assessment] = await listLatestAssessmentForProject(
        ctx.tx,
        ctx.project.id,
      );
      if (!assessment) {
        throw new PublicError(
          "Run an assessment first, then accept the review.",
        );
      }
      await resolveOpenHumanReviewFindings(
        ctx.tx,
        ctx.project.id,
        review.controlId,
        `Replaced by a newer review (${reviewId}).`,
        ctx.actor,
      );
      await createHumanReviewFinding(ctx.tx, {
        projectId: ctx.project.id,
        controlId: review.controlId,
        controlTitle: control.title,
        assessmentId: assessment.id,
        review,
        note,
        actor: ctx.actor,
      });
      const refreshed = await refreshRequirementsForControls(
        ctx.tx,
        ctx.project,
        [review.controlId],
      );
      await upsertRequirements(ctx.tx, refreshed.requirements);
      await insertEvidenceRecords(ctx.tx, refreshed.evidence);
      await decided("accepted");
    });
    refresh(...COMPLIANCE_LOOP_ROUTES);
    return decision === "accept" ? "Review accepted." : "Review rejected.";
  });
}
