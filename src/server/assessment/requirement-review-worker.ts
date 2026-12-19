import "server-only";

import { createHash } from "node:crypto";

import { reviewCriterionFor } from "@complyloop/analysis-core/catalog/rgaa/review-criteria";
import {
  AI_REVIEW_FEATURE_ID,
  type RequirementAiReview,
} from "@complyloop/analysis-core/contract/ai-review";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { captureReviewPack } from "@complyloop/analysis-core/runtime/review-capture";
import { getDrizzle } from "@complyloop/db/postgres";
import { insertEvidence } from "@complyloop/db/repo/evidence";
import { getProjectById } from "@complyloop/db/repo/projects";
import {
  getAiReviewById,
  listAiReviewsForRequirement,
  updateAiReview,
} from "@complyloop/db/repo/requirement-ai-reviews";

import {
  draftRequirementReview,
  modelAcceptsImages,
  packPromptLines,
} from "@/ai/requirement-review";

import { prepareOrgOwnAiCall } from "../ai/ai-config";
import { reportError } from "../observability";
import { withProjectLock } from "../workspace/db";
import { controlById } from "../workspace/workspace";

const NO_PAGES_MESSAGE =
  "None of the configured pages could be loaded, so there was nothing to review. Check the live site URL and routes.";
const AI_FAILED_MESSAGE = "The AI call failed. Try again.";

const REUSABLE = new Set(["ready", "accepted"]);

async function settle(
  review: RequirementAiReview,
  patch: Partial<RequirementAiReview>,
): Promise<void> {
  await withProjectLock(review.projectId, async (tx) => {
    const live = await getAiReviewById(tx, review.id, { forUpdate: true });
    if (live?.status !== "queued") return;
    const next: RequirementAiReview = {
      ...live,
      ...patch,
      completedAt: new Date().toISOString(),
    };
    if (next.status === "ready") {
      const older = await listAiReviewsForRequirement(
        tx,
        review.projectId,
        review.requirementId,
        20,
      );
      for (const previous of older) {
        if (previous.id !== review.id && previous.status === "ready") {
          await updateAiReview(tx, { ...previous, status: "superseded" });
        }
      }
    }
    await updateAiReview(tx, next);
    await insertEvidence(tx, {
      kind: "requirement_ai_review",
      summary:
        next.status === "ready"
          ? `AI review drafted for ${next.controlId}: ${next.verdict}`
          : `AI review failed for ${next.controlId}: ${next.error}`,
      projectId: next.projectId,
      controlId: next.controlId,
      detail: {
        event: next.status === "ready" ? "drafted" : "failed",
        reviewId: next.id,
        model: next.model,
        verdict: next.verdict,
        confidence: next.confidence,
        featureId: next.featureId,
      },
    });
  });
}

/** The queue gave up on the job: show the person a failed review, not a spinner. */
export async function failQueuedReview(reviewId: string): Promise<void> {
  const review = await getAiReviewById(await getDrizzle(), reviewId);
  if (review?.status === "queued") {
    await settle(review, { status: "failed", error: AI_FAILED_MESSAGE });
  }
}

/**
 * Runs a `review_requirement` job: capture the page extracts, ask the model,
 * store the draft. A person decides it later; nothing here changes a status.
 * An unavailable key or unreachable site is a recorded failure, not a retry.
 */
export async function runRequirementReviewJob(reviewId: string): Promise<void> {
  const drizzle = await getDrizzle();
  const review = await getAiReviewById(drizzle, reviewId);
  if (review?.status !== "queued") return;

  const fail = (error: string) => settle(review, { status: "failed", error });

  const project = await getProjectById(drizzle, review.projectId);
  const criterion = reviewCriterionFor(review.controlId);
  if (!project || !criterion) {
    await fail("This requirement can't be reviewed.");
    return;
  }

  let config;
  try {
    config = await prepareOrgOwnAiCall(project.orgId);
  } catch (error) {
    await fail(
      error instanceof PublicError ? error.message : AI_FAILED_MESSAGE,
    );
    return;
  }

  const withImages = criterion.vision && modelAcceptsImages(config.modelId);
  let capture;
  try {
    capture = await captureReviewPack({
      runtimeBaseUrl: project.runtimeBaseUrl,
      runtimeRoutes: project.runtimeRoutes,
      kind: criterion.pack,
      withImages,
    });
  } catch (error) {
    if (error instanceof PublicError) {
      await fail(error.message);
      return;
    }
    throw error;
  }
  if (capture.pagesVisited === 0) {
    await fail(NO_PAGES_MESSAGE);
    return;
  }

  const packHash = createHash("sha256")
    .update(
      [
        AI_REVIEW_FEATURE_ID,
        criterion.question,
        ...packPromptLines(capture.items),
        ...capture.items.map((item) => item.imageUrl ?? ""),
        ...[...capture.images].map(
          ([id, bytes]) =>
            `${id}:${createHash("sha256").update(bytes).digest("hex")}`,
        ),
      ].join("\n"),
    )
    .digest("hex");
  const base = {
    pack: capture.items,
    packHash,
    imagesSent: capture.images.size > 0,
    coverage: {
      pagesVisited: capture.pagesVisited,
      pagesFailed: capture.failures.length,
      truncated: capture.truncated,
    },
    featureId: AI_REVIEW_FEATURE_ID,
  };

  const previous = (
    await listAiReviewsForRequirement(
      drizzle,
      review.projectId,
      review.requirementId,
      10,
    )
  ).find(
    (candidate) =>
      candidate.id !== review.id &&
      candidate.packHash === packHash &&
      candidate.model === config.modelId &&
      candidate.verdict !== undefined &&
      REUSABLE.has(candidate.status),
  );
  if (previous) {
    await settle(review, {
      ...base,
      status: "ready",
      model: previous.model,
      verdict: previous.verdict,
      confidence: previous.confidence,
      reasoning: previous.reasoning,
      observations: previous.observations,
    });
    return;
  }

  const draft = await draftRequirementReview({
    control: controlById(review.controlId),
    criterion,
    pack: capture.items,
    images: capture.images,
    config,
    onError: (error, report) => reportError(error, report),
  });
  if (!draft) {
    await fail(AI_FAILED_MESSAGE);
    return;
  }
  await settle(review, {
    ...base,
    status: "ready",
    model: config.modelId,
    ...draft,
  });
}
