import "server-only";

import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";
import type { DrizzleDb } from "@complyloop/db/postgres";
import { insertEvidence } from "@complyloop/db/repo/evidence";
import { updateAiReview } from "@complyloop/db/repo/requirement-ai-reviews";

export async function failReviewInTx(
  tx: DrizzleDb,
  review: RequirementAiReview,
  error: string,
): Promise<void> {
  await updateAiReview(tx, {
    ...review,
    status: "failed",
    error,
    completedAt: new Date().toISOString(),
  });
  await insertEvidence(tx, {
    kind: "requirement_ai_review",
    summary: `AI review failed for ${review.controlId}: ${error}`,
    projectId: review.projectId,
    controlId: review.controlId,
    detail: {
      event: "failed",
      reviewId: review.id,
      featureId: review.featureId,
    },
  });
}
