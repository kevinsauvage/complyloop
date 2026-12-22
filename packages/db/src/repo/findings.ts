import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";

import type { Finding } from "@complyloop/analysis-core/contract/entities";
import type { AssessmentEngine } from "@complyloop/analysis-core/contract/finding-types";
import {
  isOneOf,
  zeroCounts,
} from "@complyloop/analysis-core/contract/literal-sets";
import { DEFAULT_PAGE_SIZE } from "@complyloop/analysis-core/contract/project-types";
import {
  FINDING_STATUSES,
  type FindingStatus,
  type RemediationStatus,
  type Severity,
  SEVERITY_RANK,
} from "@complyloop/analysis-core/contract/statuses";

import type { DrizzleDb } from "../postgres.ts";
import { findings, remediations } from "../schema.ts";
import { findingToRow } from "./mappers.ts";
import { upsertPayloadRows } from "./upsert-guard.ts";

export async function getFindingById(
  drizzle: DrizzleDb,
  findingId: string,
): Promise<Finding | undefined> {
  const rows = await drizzle
    .select({ payload: findings.payload })
    .from(findings)
    .where(eq(findings.id, findingId))
    .limit(1);
  return rows[0]?.payload;
}

export async function listFindingsByIds(
  drizzle: DrizzleDb,
  findingIds: readonly string[],
): Promise<Finding[]> {
  if (findingIds.length === 0) return [];
  const rows = await drizzle
    .select({ payload: findings.payload })
    .from(findings)
    .where(inArray(findings.id, [...findingIds]));
  return rows.map((row) => row.payload);
}

export interface ListFindingsOptions {
  statuses?: readonly FindingStatus[];
  controlIds?: readonly string[];
  /** Page-read cap, severity-first; callers surface truncation. Omit for history. */
  limit?: number;
}

/** Payloads are ~1KB, so a capped load stays in single-digit MB. */
export const FINDINGS_LIST_LOAD_LIMIT = 5_000;

export async function listFindingsForProject(
  drizzle: DrizzleDb,
  projectId: string,
  options: ListFindingsOptions = {},
): Promise<Finding[]> {
  const { statuses, controlIds, limit } = options;
  if (statuses?.length === 0 || controlIds?.length === 0) return [];
  const query = drizzle
    .select({ payload: findings.payload })
    .from(findings)
    .where(findingsPageWhere(projectId, { statuses, controlIds }))
    .orderBy(asc(findings.severityRank), asc(findings.id));
  const rows = limit === undefined ? await query : await query.limit(limit);
  return rows.map((row) => row.payload);
}

export interface FindingsPageFilters {
  statuses?: readonly FindingStatus[];
  severity?: Severity;
  controlId?: string;
  controlIds?: readonly string[];
  excludeControlIds?: readonly string[];
  engine?: AssessmentEngine;
  remediation?: RemediationStatus;
  search?: FindingSearch;
}

/** Catalog text lives outside the database, so the caller resolves the controls whose text matches. */
export interface FindingSearch {
  text: string;
  matchingControlIds: readonly string[];
}

const SEARCHED_TEXT = sql`concat_ws(' ',
  ${findings.payload}->>'reason',
  concat_ws(':', ${findings.payload}#>>'{location,filePath}', ${findings.payload}#>>'{location,line}'),
  concat_ws(' › ', ${findings.payload}#>>'{location,url}', coalesce(nullif(${findings.payload}#>>'{location,elementLabel}', ''), ${findings.payload}#>>'{location,selector}')),
  ${findings.payload}#>>'{location,pages}',
  ${findings.payload}#>>'{location,detail}')`;

function findingsPageWhere(
  projectId: string,
  filters: FindingsPageFilters = {},
): SQL | undefined {
  const conditions = [eq(findings.projectId, projectId)];
  if (filters.statuses && filters.statuses.length > 0) {
    conditions.push(inArray(findings.status, [...filters.statuses]));
  }
  if (filters.controlIds) {
    conditions.push(inArray(findings.controlId, [...filters.controlIds]));
  }
  if (filters.excludeControlIds?.length) {
    conditions.push(
      notInArray(findings.controlId, [...filters.excludeControlIds]),
    );
  }
  if (filters.severity) {
    conditions.push(eq(findings.severityRank, SEVERITY_RANK[filters.severity]));
  }
  if (filters.controlId) {
    conditions.push(eq(findings.controlId, filters.controlId));
  }
  if (filters.engine) {
    conditions.push(eq(findings.engine, filters.engine));
  }
  if (filters.remediation) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM ${remediations} WHERE ${remediations.findingId} = ${findings.id} AND ${remediations.status} = ${filters.remediation})`,
    );
  }
  if (filters.search) {
    const { text, matchingControlIds } = filters.search;
    conditions.push(
      sql`(${inArray(findings.controlId, [...matchingControlIds])} OR strpos(lower(${SEARCHED_TEXT}), lower(${text})) > 0)`,
    );
  }
  return and(...conditions);
}

export async function listFindingIdsForQueue(
  drizzle: DrizzleDb,
  projectId: string,
  filters: FindingsPageFilters = {},
): Promise<string[]> {
  const rows = await drizzle
    .select({ id: findings.id })
    .from(findings)
    .where(findingsPageWhere(projectId, filters))
    .orderBy(asc(findings.severityRank), asc(findings.id));
  return rows.map((row) => row.id);
}

export interface FindingsPageOptions extends FindingsPageFilters {
  page?: number;
  pageSize?: number;
}

export interface FindingsPage {
  rows: Finding[];
  total: number;
}

/** Severity-first, same order as `compareFindingsBySeverity`. */
export async function listFindingsPageForProject(
  drizzle: DrizzleDb,
  projectId: string,
  options: FindingsPageOptions = {},
): Promise<FindingsPage> {
  const { page = 1, pageSize = DEFAULT_PAGE_SIZE, ...filters } = options;
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const where = findingsPageWhere(projectId, filters);
  const [countRows, rows] = await Promise.all([
    drizzle.select({ value: count() }).from(findings).where(where),
    drizzle
      .select({ payload: findings.payload })
      .from(findings)
      .where(where)
      .orderBy(asc(findings.severityRank), asc(findings.id))
      .limit(pageSize)
      .offset((safePage - 1) * pageSize),
  ]);
  return {
    rows: rows.map((row) => row.payload),
    total: Number(countRows[0]?.value ?? 0),
  };
}

export async function countFindingsByStatusForList(
  drizzle: DrizzleDb,
  projectId: string,
  filters: Pick<
    FindingsPageFilters,
    | "severity"
    | "controlId"
    | "controlIds"
    | "excludeControlIds"
    | "engine"
    | "remediation"
    | "search"
  > = {},
): Promise<Record<FindingStatus, number>> {
  const rows = await drizzle
    .select({ status: findings.status, value: count() })
    .from(findings)
    .where(findingsPageWhere(projectId, filters))
    .groupBy(findings.status);
  const counts = zeroCounts(FINDING_STATUSES);
  for (const row of rows) {
    if (isOneOf(FINDING_STATUSES, row.status)) {
      counts[row.status] = Number(row.value ?? 0);
    }
  }
  return counts;
}

export const FINDINGS_EXPORT_LIMIT = 5_000;

/** Newest `limitPerProject` rows per project; extras are reported, never cut silently. */
export async function listFindingsForExportForProjects(
  drizzle: DrizzleDb,
  projectIds: readonly string[],
  limitPerProject: number = FINDINGS_EXPORT_LIMIT,
): Promise<{ findings: Finding[]; truncatedProjectIds: string[] }> {
  const pages = await Promise.all(
    projectIds.map(async (projectId) => {
      const rows = await drizzle
        .select({ payload: findings.payload })
        .from(findings)
        .where(eq(findings.projectId, projectId))
        .orderBy(sql`${findings.detectedAt} DESC NULLS LAST`, desc(findings.id))
        .limit(limitPerProject + 1);
      return {
        projectId,
        findings: rows.slice(0, limitPerProject).map((row) => row.payload),
        truncated: rows.length > limitPerProject,
      };
    }),
  );
  return {
    findings: pages.flatMap((page) => page.findings),
    truncatedProjectIds: pages
      .filter((page) => page.truncated)
      .map((page) => page.projectId),
  };
}

export async function countFindingsByStatusForProject(
  drizzle: DrizzleDb,
  projectId: string,
  controlIds?: readonly string[],
): Promise<Record<FindingStatus, number>> {
  const rows = await drizzle
    .select({ status: findings.status, value: count() })
    .from(findings)
    .where(findingsPageWhere(projectId, controlIds ? { controlIds } : {}))
    .groupBy(findings.status);
  const counts = zeroCounts(FINDING_STATUSES);
  for (const row of rows) {
    if (isOneOf(FINDING_STATUSES, row.status)) {
      counts[row.status] = Number(row.value ?? 0);
    }
  }
  return counts;
}

export async function countOpenFindingsByControlForProject(
  drizzle: DrizzleDb,
  projectId: string,
  controlIds?: readonly string[],
): Promise<Map<string, number>> {
  if (controlIds && controlIds.length === 0) return new Map();
  const rows = await drizzle
    .select({ controlId: findings.controlId, value: count() })
    .from(findings)
    .where(
      and(
        eq(findings.projectId, projectId),
        eq(findings.status, "open"),
        controlIds ? inArray(findings.controlId, [...controlIds]) : undefined,
      ),
    )
    .groupBy(findings.controlId);
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.controlId, Number(row.value ?? 0));
  }
  return counts;
}

/** Findings a sticky human decision is masking, so a regression still surfaces. */
export async function countOpenFindingsDetectedAfter(
  drizzle: DrizzleDb,
  projectId: string,
  sinceByControl: ReadonlyMap<string, Date>,
): Promise<Map<string, number>> {
  if (sinceByControl.size === 0) return new Map();
  const rows = await drizzle
    .select({ controlId: findings.controlId, value: count() })
    .from(findings)
    .where(
      and(
        eq(findings.projectId, projectId),
        eq(findings.status, "open"),
        or(
          ...[...sinceByControl].map(([controlId, since]) =>
            and(
              eq(findings.controlId, controlId),
              gt(findings.detectedAt, since.toISOString()),
            ),
          ),
        ),
      ),
    )
    .groupBy(findings.controlId);
  return new Map(rows.map((row) => [row.controlId, Number(row.value)]));
}

export async function listOpenFindingsForControls(
  drizzle: DrizzleDb,
  projectId: string,
  controlIds: readonly string[],
): Promise<Finding[]> {
  if (controlIds.length === 0) return [];
  const rows = await drizzle
    .select({ payload: findings.payload })
    .from(findings)
    .where(
      and(
        eq(findings.projectId, projectId),
        eq(findings.status, "open"),
        inArray(findings.controlId, [...controlIds]),
      ),
    );
  return rows.map((row) => row.payload);
}

export async function upsertFindings(
  tx: DrizzleDb,
  items: ReadonlyArray<Finding>,
): Promise<void> {
  await upsertPayloadRows(items, findingToRow, async (rows) => {
    await tx
      .insert(findings)
      .values(rows)
      .onConflictDoUpdate({
        target: findings.id,
        set: {
          projectId: sql`excluded.project_id`,
          controlId: sql`excluded.control_id`,
          assessmentId: sql`excluded.assessment_id`,
          status: sql`excluded.status`,
          // Projections must follow the payload or filters/ordering go stale.
          kind: sql`excluded.kind`,
          severityRank: sql`excluded.severity_rank`,
          engine: sql`excluded.engine`,
          detectedAt: sql`excluded.detected_at`,
          payload: sql`excluded.payload`,
        },
      });
  });
}
