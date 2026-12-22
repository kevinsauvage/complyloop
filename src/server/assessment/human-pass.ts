import "server-only";

import type { Requirement } from "@complyloop/analysis-core/contract/entities";
import type { Control } from "@complyloop/analysis-core/contract/project-types";
import type { DrizzleDb } from "@complyloop/db/postgres";
import { insertEvidence } from "@complyloop/db/repo/evidence";
import { upsertRequirements } from "@complyloop/db/repo/requirements";

import { setRequirementHumanDetermination } from "@/core/requirements/requirement-human-determination";

import { resolveOpenHumanReviewFindings } from "./human-review-findings";

/** A person passes a manual requirement, from their own review or from an AI draft they accepted. */
export async function recordHumanPass(
  tx: DrizzleDb,
  input: {
    requirement: Requirement;
    control: Control;
    note: string;
    actor: string | undefined;
    aiReview?: { id: string; model?: string };
  },
): Promise<void> {
  const { requirement, control, note, actor, aiReview } = input;
  const { projectId, controlId } = requirement;
  const passNote = aiReview
    ? `AI-assisted review ${aiReview.id} (${aiReview.model ?? "unknown model"}): ${note}`
    : note;
  await resolveOpenHumanReviewFindings(
    tx,
    projectId,
    controlId,
    aiReview
      ? `Superseded by an accepted review (${aiReview.id}).`
      : `Closed by a human pass: ${note}`,
    actor,
  );
  const { updated, previous } = setRequirementHumanDetermination(requirement, {
    kind: "humanPass",
    humanPass: { note: passNote, at: new Date().toISOString() },
  });
  await insertEvidence(tx, {
    kind: "requirement_human_passed",
    summary: `${control.code} marked passed (human review${aiReview ? " of an AI draft" : ""}): ${note}`,
    projectId,
    controlId,
    detail: {
      note: passNote,
      from: previous,
      to: "passed",
      ...(aiReview ? { reviewId: aiReview.id } : {}),
    },
    actor,
  });
  if (previous !== "passed") {
    await insertEvidence(tx, {
      kind: "requirement_status_changed",
      summary: `${control.code} (${control.title}): ${previous} → passed — human review`,
      projectId,
      controlId,
      detail: {
        from: previous,
        to: "passed",
        regression: false,
        humanPass: true,
      },
      actor,
    });
  }
  await upsertRequirements(tx, [updated]);
}
