import { desc, eq, inArray } from "drizzle-orm";

import type { Assessment } from "@complyloop/analysis-core/contract/entities";

import type { DrizzleDb } from "../postgres.ts";
import { assessments } from "../schema.ts";
import { assessmentFromRow, assessmentToRow } from "./mappers.ts";

export async function insertAssessment(
  tx: DrizzleDb,
  assessment: Assessment,
): Promise<void> {
  await tx.insert(assessments).values(assessmentToRow(assessment));
}

export async function listAssessmentsForProjects(
  drizzle: DrizzleDb,
  projectIds: readonly string[],
): Promise<Assessment[]> {
  if (projectIds.length === 0) return [];
  const rows = await drizzle
    .select()
    .from(assessments)
    .where(inArray(assessments.projectId, [...projectIds]))
    .orderBy(desc(assessments.completedAt), desc(assessments.startedAt));
  return rows.map((row) => assessmentFromRow(row));
}

export async function getAssessmentById(
  drizzle: DrizzleDb,
  id: string,
): Promise<Assessment | undefined> {
  const [row] = await drizzle
    .select()
    .from(assessments)
    .where(eq(assessments.id, id))
    .limit(1);
  return row && assessmentFromRow(row);
}

/** Webhook pushes append rows without bound: hot paths must not read the full history. */
export async function listLatestAssessmentForProject(
  drizzle: DrizzleDb,
  projectId: string,
): Promise<Assessment[]> {
  const rows = await drizzle
    .select()
    .from(assessments)
    .where(eq(assessments.projectId, projectId))
    .orderBy(desc(assessments.completedAt), desc(assessments.startedAt))
    .limit(1);
  return rows.map((row) => assessmentFromRow(row));
}

export async function listAssessmentHistoryForProject(
  drizzle: DrizzleDb,
  projectId: string,
  limit: number,
): Promise<Assessment[]> {
  const rows = await drizzle
    .select()
    .from(assessments)
    .where(eq(assessments.projectId, projectId))
    .orderBy(desc(assessments.completedAt), desc(assessments.startedAt))
    .limit(limit);
  return rows.map((row) => assessmentFromRow(row));
}
