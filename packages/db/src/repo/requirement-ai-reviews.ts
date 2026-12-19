import { and, desc, eq, inArray } from "drizzle-orm";

import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";

import type { DrizzleDb } from "../postgres.ts";
import { requirementAiReviews } from "../schema.ts";

function toRow(review: RequirementAiReview) {
  return {
    id: review.id,
    projectId: review.projectId,
    requirementId: review.requirementId,
    controlId: review.controlId,
    status: review.status,
    createdAt: review.createdAt,
    payload: review,
  };
}

export async function insertAiReview(
  tx: DrizzleDb,
  review: RequirementAiReview,
): Promise<void> {
  await tx.insert(requirementAiReviews).values(toRow(review));
}

/** Rewrites one review by id (worker result, a person's decision, supersede). */
export async function updateAiReview(
  tx: DrizzleDb,
  review: RequirementAiReview,
): Promise<void> {
  const { id: _id, ...set } = toRow(review);
  void _id;
  await tx
    .update(requirementAiReviews)
    .set(set)
    .where(eq(requirementAiReviews.id, review.id));
}

export async function getAiReviewById(
  tx: DrizzleDb,
  reviewId: string,
  options: { forUpdate?: boolean } = {},
): Promise<RequirementAiReview | undefined> {
  const query = tx
    .select({ payload: requirementAiReviews.payload })
    .from(requirementAiReviews)
    .where(eq(requirementAiReviews.id, reviewId))
    .limit(1);
  const rows = await (options.forUpdate ? query.for("update") : query);
  return rows[0]?.payload;
}

/** Newest first, capped: the requirement page shows the latest and a short history. */
export async function listAiReviewsForRequirement(
  tx: DrizzleDb,
  projectId: string,
  requirementId: string,
  limit = 10,
): Promise<RequirementAiReview[]> {
  const rows = await tx
    .select({ payload: requirementAiReviews.payload })
    .from(requirementAiReviews)
    .where(
      and(
        eq(requirementAiReviews.projectId, projectId),
        eq(requirementAiReviews.requirementId, requirementId),
      ),
    )
    .orderBy(desc(requirementAiReviews.createdAt))
    .limit(limit);
  return rows.map((row) => row.payload);
}

/** The most recent review of each given control, for the requirements list. */
export async function latestAiReviewsByControl(
  tx: DrizzleDb,
  projectId: string,
  controlIds: readonly string[],
): Promise<Map<string, RequirementAiReview>> {
  const latest = new Map<string, RequirementAiReview>();
  if (controlIds.length === 0) return latest;
  const rows = await tx
    .selectDistinctOn([requirementAiReviews.controlId], {
      payload: requirementAiReviews.payload,
    })
    .from(requirementAiReviews)
    .where(
      and(
        eq(requirementAiReviews.projectId, projectId),
        inArray(requirementAiReviews.controlId, [...controlIds]),
      ),
    )
    .orderBy(
      requirementAiReviews.controlId,
      desc(requirementAiReviews.createdAt),
    );
  for (const row of rows) latest.set(row.payload.controlId, row.payload);
  return latest;
}
