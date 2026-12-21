import { and, count, desc, eq, inArray, sql } from "drizzle-orm";

import {
  isOneOf,
  zeroCounts,
} from "@complyloop/analysis-core/contract/literal-sets";
import {
  REQUIREMENT_STATUSES,
  type RequirementStatus,
} from "@complyloop/analysis-core/contract/statuses";

import type { DrizzleDb } from "../postgres.ts";
import { alerts, assessments, findings, requirements } from "../schema.ts";
import { listLatestAssessmentJobs } from "./assessment-jobs.ts";

/** One grouped query per metric, never a runtime load per project. */
export interface PortfolioProjectRow {
  projectId: string;
  requirements: Record<RequirementStatus, number>;
  openViolations: number;
  unreadAlerts: number;
  lastCompletedAt: string | null;
  latestJobStatus: string | null;
  latestJobAt: string | null;
}

/** String-mode `timestamptz` comes back in the server's own form, not ISO: normalise. */
function isoOrNull(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** Projects with no rows still get a row. Counts cover only each project's preset controls. */
export async function listPortfolioForProjects(
  drizzle: DrizzleDb,
  projectIds: readonly string[],
  scopes: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): Promise<PortfolioProjectRow[]> {
  if (projectIds.length === 0) return [];
  const ids = [...projectIds];
  const inScope = (projectId: string, controlId: string) =>
    scopes.get(projectId)?.has(controlId) ?? true;

  const [
    requirementRows,
    openViolationRows,
    alertRows,
    assessmentRows,
    jobRows,
  ] = await Promise.all([
    drizzle
      .select({
        projectId: requirements.projectId,
        controlId: requirements.controlId,
        status: requirements.status,
        value: count(),
      })
      .from(requirements)
      .where(inArray(requirements.projectId, ids))
      .groupBy(
        requirements.projectId,
        requirements.controlId,
        requirements.status,
      ),
    drizzle
      .select({
        projectId: findings.projectId,
        controlId: findings.controlId,
        value: count(),
      })
      .from(findings)
      .where(
        and(
          inArray(findings.projectId, ids),
          eq(findings.status, "open"),
          eq(findings.kind, "violation"),
        ),
      )
      .groupBy(findings.projectId, findings.controlId),
    drizzle
      .select({ projectId: alerts.projectId, value: count() })
      .from(alerts)
      .where(and(inArray(alerts.projectId, ids), eq(alerts.read, false)))
      .groupBy(alerts.projectId),
    // `max()` returns driver text; `NULLS LAST` because an in-flight run has `completed_at` null.
    drizzle
      .selectDistinctOn([assessments.projectId], {
        projectId: assessments.projectId,
        completedAt: assessments.completedAt,
      })
      .from(assessments)
      .where(inArray(assessments.projectId, ids))
      .orderBy(
        assessments.projectId,
        sql`${assessments.completedAt} DESC NULLS LAST`,
        sql`${assessments.startedAt} DESC NULLS LAST`,
        desc(assessments.id),
      ),
    listLatestAssessmentJobs(drizzle, ids),
  ]);

  const byProject = new Map<string, PortfolioProjectRow>(
    ids.map((projectId) => [
      projectId,
      {
        projectId,
        requirements: zeroCounts(REQUIREMENT_STATUSES),
        openViolations: 0,
        unreadAlerts: 0,
        lastCompletedAt: null,
        latestJobStatus: null,
        latestJobAt: null,
      },
    ]),
  );

  for (const row of requirementRows) {
    const entry = byProject.get(row.projectId);
    if (!entry || !inScope(row.projectId, row.controlId)) continue;
    if (isOneOf(REQUIREMENT_STATUSES, row.status)) {
      entry.requirements[row.status] += Number(row.value ?? 0);
    }
  }
  for (const row of openViolationRows) {
    const entry = byProject.get(row.projectId);
    if (!entry || !inScope(row.projectId, row.controlId)) continue;
    entry.openViolations += Number(row.value ?? 0);
  }
  for (const row of alertRows) {
    const entry = byProject.get(row.projectId);
    if (entry) entry.unreadAlerts = Number(row.value ?? 0);
  }
  for (const row of assessmentRows) {
    const entry = byProject.get(row.projectId);
    if (entry) entry.lastCompletedAt = isoOrNull(row.completedAt);
  }
  for (const row of jobRows) {
    const entry = byProject.get(row.projectId);
    if (!entry) continue;
    entry.latestJobStatus = row.status;
    entry.latestJobAt = isoOrNull(row.updatedAt);
  }

  return ids.map((projectId) => byProject.get(projectId)!);
}
