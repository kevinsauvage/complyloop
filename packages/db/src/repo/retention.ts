import { type SQL, sql } from "drizzle-orm";

import type { DrizzleDb } from "../postgres.ts";

/**
 * Bounded batches: a DELETE must not hold a long lock. An assessment a finding still references
 * is never deleted (`findings.assessment_id` cascades).
 */
export interface RetentionOptions {
  assessmentsPerProject: number;
  abandonedAssessmentDays: number;
  aiReviewDays: number;
  batchSize: number;
  maxBatches: number;
  projectIds?: readonly string[];
}

export const RETENTION_DEFAULTS: RetentionOptions = {
  assessmentsPerProject: 30,
  abandonedAssessmentDays: 30,
  aiReviewDays: 30,
  batchSize: 1_000,
  maxBatches: 5,
};

export interface RetentionResult {
  assessmentsDeleted: number;
}

async function deleteInBatches(
  db: DrizzleDb,
  batchSize: number,
  maxBatches: number,
  statement: (limit: number) => Promise<ReadonlyArray<unknown>>,
): Promise<number> {
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const rows = await statement(batchSize);
    deleted += rows.length;
    if (rows.length < batchSize) break;
  }
  return deleted;
}

function scopeClause(
  options: RetentionOptions,
  qualified: string,
): SQL | SQL.Aliased {
  const ids = options.projectIds;
  if (!ids || ids.length === 0) return sql``;
  const column = sql.raw(qualified);
  return sql`AND ${column} IN (${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )})`;
}

export async function prunePipelineRetention(
  db: DrizzleDb,
  options: RetentionOptions = RETENTION_DEFAULTS,
): Promise<RetentionResult> {
  // Ranked per project: a global ranking would delete a quiet project's newest runs.
  const assessmentsDeleted = await deleteInBatches(
    db,
    options.batchSize,
    options.maxBatches,
    async (limit) =>
      db.execute(sql`
        DELETE FROM assessments
        WHERE id IN (
          SELECT ranked.id
          FROM (
            SELECT id, project_id,
                   row_number() OVER (
                     PARTITION BY project_id
                     ORDER BY completed_at DESC NULLS LAST,
                              started_at DESC NULLS LAST,
                              id DESC
                   ) AS position
            FROM assessments
            WHERE completed_at IS NOT NULL
          ) ranked
          WHERE ranked.position > ${options.assessmentsPerProject}
            ${scopeClause(options, "ranked.project_id")}
            AND NOT EXISTS (
              SELECT 1 FROM findings
              WHERE findings.project_id = ranked.project_id
                AND findings.assessment_id = ranked.id
            )
          LIMIT ${limit}
        )
        RETURNING id
      `),
  );

  const abandonedDeleted = await deleteInBatches(
    db,
    options.batchSize,
    options.maxBatches,
    async (limit) =>
      db.execute(sql`
        DELETE FROM assessments
        WHERE id IN (
          SELECT a.id FROM assessments a
          WHERE a.completed_at IS NULL
            AND a.started_at < now() - (${options.abandonedAssessmentDays} * interval '1 day')
            ${scopeClause(options, "a.project_id")}
            AND NOT EXISTS (
              SELECT 1 FROM findings
              WHERE findings.project_id = a.project_id
                AND findings.assessment_id = a.id
            )
          LIMIT ${limit}
        )
        RETURNING id
      `),
  );

  await deleteInBatches(
    db,
    options.batchSize,
    options.maxBatches,
    async (limit) =>
      db.execute(sql`
        DELETE FROM assessment_job_events
        WHERE id IN (
          SELECT e.id FROM assessment_job_events e
          WHERE e.at < now() - interval '7 days'
            ${scopeClause(options, "e.project_id")}
          LIMIT ${limit}
        )
        RETURNING id
      `),
  );

  // Accepted drafts stay: they are the record behind a human pass or finding.
  await deleteInBatches(
    db,
    options.batchSize,
    options.maxBatches,
    async (limit) =>
      db.execute(sql`
        DELETE FROM requirement_ai_reviews
        WHERE id IN (
          SELECT r.id FROM requirement_ai_reviews r
          WHERE r.status IN ('superseded', 'rejected', 'failed')
            AND r.created_at < now() - (${options.aiReviewDays} * interval '1 day')
            ${scopeClause(options, "r.project_id")}
          LIMIT ${limit}
        )
        RETURNING id
      `),
  );

  return {
    assessmentsDeleted: assessmentsDeleted + abandonedDeleted,
  };
}
