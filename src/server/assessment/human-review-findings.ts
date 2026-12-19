import "server-only";

import {
  HUMAN_REVIEW_CHECK_ID,
  type RequirementAiReview,
} from "@complyloop/analysis-core/contract/ai-review";
import type { Finding } from "@complyloop/analysis-core/contract/entities";
import type { DrizzleDb } from "@complyloop/db/postgres";
import { insertEvidence } from "@complyloop/db/repo/evidence";
import {
  listOpenFindingsForControls,
  upsertFindings,
} from "@complyloop/db/repo/findings";
import { upsertRemediations } from "@complyloop/db/repo/remediations";

export const MAX_LISTED_ELEMENTS = 8;

/** Closes the open human-review findings of one control; returns how many. */
export async function resolveOpenHumanReviewFindings(
  tx: DrizzleDb,
  projectId: string,
  controlId: string,
  note: string,
  actor?: string,
): Promise<number> {
  const open = (
    await listOpenFindingsForControls(tx, projectId, [controlId])
  ).filter((finding) => finding.analyzerId === "human-review");
  if (open.length === 0) return 0;
  await upsertFindings(
    tx,
    open.map((finding) => ({
      ...finding,
      status: "resolved" as const,
      resolvedNote: note,
    })),
  );
  for (const finding of open) {
    await insertEvidence(tx, {
      kind: "finding",
      summary: `${HUMAN_REVIEW_CHECK_ID}: finding closed — ${note}`,
      projectId,
      controlId,
      findingId: finding.id,
      assessmentId: finding.assessmentId,
      detail: { event: "resolved", reason: "human_review" },
      actor,
    });
  }
  return open.length;
}

/**
 * The finding a person creates by accepting a `looks_wrong` review. It carries
 * the AI's reasoning as its explanation; the requirement fails because of this
 * finding, which the normal remediation loop then handles.
 */
export async function createHumanReviewFinding(
  tx: DrizzleDb,
  input: {
    projectId: string;
    controlId: string;
    controlTitle: string;
    assessmentId: string;
    review: RequirementAiReview;
    note: string;
    actor?: string;
  },
): Promise<Finding> {
  const { review } = input;
  const failing = (review.observations ?? []).filter((o) => !o.ok);
  const itemsById = new Map((review.pack ?? []).map((item) => [item.id, item]));
  const listed = failing.slice(0, MAX_LISTED_ELEMENTS).map((observation) => {
    const item = itemsById.get(observation.itemId);
    return `${item?.pageUrl ?? "page"} ${item?.selector ?? ""} — ${observation.note}`.trim();
  });
  const pages = [
    ...new Set(
      failing.flatMap((o) => {
        const url = itemsById.get(o.itemId)?.pageUrl;
        return url ? [url] : [];
      }),
    ),
  ];
  const now = new Date().toISOString();
  const reason = `${input.controlTitle}: a reviewer confirmed this does not hold. ${input.note}`;
  const finding: Finding = {
    id: crypto.randomUUID(),
    projectId: input.projectId,
    controlId: input.controlId,
    assessmentId: input.assessmentId,
    checkId: HUMAN_REVIEW_CHECK_ID,
    status: "open",
    kind: "violation",
    severity: "serious",
    confidence: review.confidence ?? "medium",
    reason,
    location: {
      kind: "site",
      pages: pages.length > 0 ? pages : [],
      detail: [review.reasoning ?? "", ...listed].filter(Boolean).join("\n"),
    },
    fix: null,
    analyzerId: "human-review",
    analyzerRuleId: review.id,
    explanations: [
      {
        whyItFailed: review.reasoning ?? reason,
        impact:
          "People who rely on assistive technology get wrong, missing or misleading information here.",
        howToFix:
          "Correct the listed elements on the site, then ask for a new review, or mark the requirement passed after checking it yourself.",
        provenance: "ai",
        confidence: review.confidence ?? "medium",
        generatedAt: review.completedAt ?? now,
      },
    ],
    detectedAt: now,
  };
  await upsertFindings(tx, [finding]);
  await upsertRemediations(tx, [
    {
      id: crypto.randomUUID(),
      findingId: finding.id,
      status: "detected",
      suggestion: null,
      history: [],
    },
  ]);
  await insertEvidence(tx, {
    kind: "finding",
    summary: `${HUMAN_REVIEW_CHECK_ID}: ${input.controlTitle} — confirmed by review ${review.id}`,
    projectId: input.projectId,
    controlId: input.controlId,
    findingId: finding.id,
    assessmentId: input.assessmentId,
    detail: {
      event: "detected",
      analyzerId: "human-review",
      reviewId: review.id,
      model: review.model,
    },
    actor: input.actor,
  });
  return finding;
}
