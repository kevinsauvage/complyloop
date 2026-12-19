import { and, asc, eq, gt, sql } from "drizzle-orm";

import type { DrizzleDb } from "../postgres.ts";
import { assessmentJobEvents, evidence } from "../schema.ts";

export type AssessmentJobEventRow = typeof assessmentJobEvents.$inferSelect;

export async function appendJobEvent(
  drizzle: DrizzleDb,
  event: typeof assessmentJobEvents.$inferInsert,
): Promise<void> {
  await drizzle.insert(assessmentJobEvents).values(event);
}

/** Scoped to the project so another tenant's job id reads as empty. */
export async function listJobEvents(
  drizzle: DrizzleDb,
  projectId: string,
  jobId: string,
  afterId = 0,
): Promise<AssessmentJobEventRow[]> {
  return drizzle
    .select()
    .from(assessmentJobEvents)
    .where(
      and(
        eq(assessmentJobEvents.projectId, projectId),
        eq(assessmentJobEvents.jobId, jobId),
        gt(assessmentJobEvents.id, afterId),
      ),
    )
    .orderBy(asc(assessmentJobEvents.id))
    .limit(1_000);
}

/**
 * Assessment id → job, from the completion evidence (written with the results,
 * unlike events), for runs recent enough to still have their step detail.
 */
export async function jobIdsByAssessment(
  drizzle: DrizzleDb,
  projectId: string,
): Promise<Map<string, string>> {
  const rows = await drizzle
    .select({
      assessmentId: evidence.assessmentId,
      detail: evidence.detail,
    })
    .from(evidence)
    .where(
      and(
        eq(evidence.projectId, projectId),
        eq(evidence.kind, "assessment_job"),
        gt(evidence.at, sql`now() - interval '7 days'`),
      ),
    );
  return new Map(
    rows.flatMap((row) =>
      row.assessmentId && typeof row.detail?.jobId === "string"
        ? [[row.assessmentId, row.detail.jobId] as const]
        : [],
    ),
  );
}
