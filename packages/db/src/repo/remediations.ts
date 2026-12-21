import { and, eq, inArray, sql } from "drizzle-orm";

import type { Remediation } from "@complyloop/analysis-core/contract/entities";
import type { FindingStatus } from "@complyloop/analysis-core/contract/statuses";

import type { DrizzleDb } from "../postgres.ts";
import { findings, remediations } from "../schema.ts";
import { remediationToRow } from "./mappers.ts";
import { upsertPayloadRows } from "./upsert-guard.ts";

export async function getRemediationByFindingId(
  drizzle: DrizzleDb,
  findingId: string,
): Promise<Remediation | undefined> {
  const rows = await drizzle
    .select({ payload: remediations.payload })
    .from(remediations)
    .where(eq(remediations.findingId, findingId))
    .limit(1);
  return rows[0]?.payload;
}

export interface ListRemediationsOptions {
  findingStatuses?: readonly FindingStatus[];
}

export async function listRemediationsForProject(
  drizzle: DrizzleDb,
  projectId: string,
  options: ListRemediationsOptions = {},
): Promise<Remediation[]> {
  // Join instead of an IN list that grows with history.
  const { findingStatuses } = options;
  // An empty list matches nothing, never "no filter".
  if (findingStatuses && findingStatuses.length === 0) return [];
  const where =
    findingStatuses && findingStatuses.length > 0
      ? and(
          eq(findings.projectId, projectId),
          inArray(findings.status, [...findingStatuses]),
        )
      : eq(findings.projectId, projectId);
  const rows = await drizzle
    .select({ payload: remediations.payload })
    .from(remediations)
    .innerJoin(findings, eq(remediations.findingId, findings.id))
    .where(where);
  return rows.map((row) => row.payload);
}

export async function listRemediationsForFindings(
  drizzle: DrizzleDb,
  findingIds: readonly string[],
): Promise<Remediation[]> {
  if (findingIds.length === 0) return [];
  const rows = await drizzle
    .select({ payload: remediations.payload })
    .from(remediations)
    .where(inArray(remediations.findingId, [...findingIds]));
  return rows.map((row) => row.payload);
}

export async function upsertRemediations(
  tx: DrizzleDb,
  items: ReadonlyArray<Remediation>,
): Promise<void> {
  await upsertPayloadRows(items, remediationToRow, async (rows) => {
    await tx
      .insert(remediations)
      .values(rows)
      .onConflictDoUpdate({
        target: remediations.id,
        set: {
          findingId: sql`excluded.finding_id`,
          status: sql`excluded.status`,
          payload: sql`excluded.payload`,
        },
      });
  });
}
