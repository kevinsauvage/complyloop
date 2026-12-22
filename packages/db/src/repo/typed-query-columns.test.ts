import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import type {
  Assessment,
  Finding,
} from "@complyloop/analysis-core/contract/entities";

import { closeDrizzle, getDrizzle } from "../postgres.ts";
import {
  cleanupProjectSliceFixture,
  insertProjectSliceFixture,
} from "../test-fixtures/project-slice-fixture.ts";
import {
  insertAssessment,
  listLatestAssessmentForProject,
} from "./assessments.ts";
import {
  insertEvidenceRecords,
  listLatestRegressionsForProject,
} from "./evidence.ts";
import {
  countOpenFindingsDetectedAfter,
  getFindingById,
  upsertFindings,
} from "./findings.ts";

/**
 * Opt-in: needs a migrated Postgres (`DATABASE_URL`). Run via `npm run test:db`.
 *
 * These pin the reason the columns are typed (drizzle/0006): comparing or
 * ordering the JSONB text was only correct for UTC `Z` strings. A payload with
 * a numeric offset sorts differently as text and as an instant, so each case
 * below would pass with the old query and fail if the column stops being used.
 */
const enabled = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!enabled)("typed query columns", () => {
  afterAll(async () => {
    await closeDrizzle();
  });

  it("counts re-arm findings by instant, not by payload text", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-typed-detected`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    const base = await getFindingById(drizzle, fixture.findingOneId);
    if (!base) throw new Error("Expected seeded finding.");

    const offsetFinding: Finding = {
      ...base,
      id: `finding-offset-${suffix}`,
      status: "open",
      // 23:00+02:00 == 21:00Z: later as text, earlier as an instant than the
      // 22:00Z cutoff below.
      detectedAt: "2026-01-01T23:00:00+02:00",
    };
    await upsertFindings(drizzle, [offsetFinding]);

    try {
      const counts = await countOpenFindingsDetectedAfter(
        drizzle,
        fixture.projectId,
        new Map([[fixture.controlId, new Date("2026-01-01T22:00:00.000Z")]]),
      );
      expect(counts.get(fixture.controlId) ?? 0).toBe(0);

      const beforeOffset = await countOpenFindingsDetectedAfter(
        drizzle,
        fixture.projectId,
        new Map([[fixture.controlId, new Date("2026-01-01T20:00:00.000Z")]]),
      );
      expect(beforeOffset.get(fixture.controlId) ?? 0).toBeGreaterThan(0);

      const otherControl = `other-${suffix}`;
      await upsertFindings(drizzle, [
        { ...offsetFinding, id: `other-${suffix}`, controlId: otherControl },
      ]);
      const perControl = await countOpenFindingsDetectedAfter(
        drizzle,
        fixture.projectId,
        new Map([
          [fixture.controlId, new Date("2026-01-01T22:00:00.000Z")],
          [otherControl, new Date("2026-01-01T20:00:00.000Z")],
        ]),
      );
      expect([...perControl]).toEqual([[otherControl, 1]]);
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });

  it("refreshes typed projections when a finding is upserted again", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-typed-projection`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    const base = await getFindingById(drizzle, fixture.findingOneId);
    if (!base) throw new Error("Expected seeded finding.");

    // Same id, downgraded: the typed columns drive filters, ordering and
    // portfolio counts, so they must follow the payload on update.
    const downgraded: Finding = {
      ...base,
      kind: "warning",
      severity: "minor",
      analyzerId: "axe",
      detectedAt: "2026-02-02T00:00:00.000Z",
    };
    await upsertFindings(drizzle, [downgraded]);

    try {
      const rows = await drizzle.execute(sql`
        SELECT kind, severity_rank, engine, detected_at
        FROM findings WHERE id = ${fixture.findingOneId}
      `);
      const row = rows[0] as {
        kind: string;
        severity_rank: number;
        engine: string;
        detected_at: string;
      };
      expect(row.kind).toBe("warning");
      expect(row.severity_rank).toBe(3);
      expect(row.engine).toBe("runtime");
      expect(new Date(row.detected_at).toISOString()).toBe(
        "2026-02-02T00:00:00.000Z",
      );
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });

  it("orders assessments by instant, not by payload text", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-typed-completed`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    const summary = {
      passed: 0,
      failed: 0,
      needs_review: 0,
      not_applicable: 0,
      unable_to_verify: 0,
    };

    const older: Assessment = {
      id: `assessment-offset-${suffix}`,
      projectId: fixture.projectId,
      // 23:30+02:00 == 21:30Z: the latest run as text, the older instant.
      startedAt: "2026-01-01T23:00:00+02:00",
      completedAt: "2026-01-01T23:30:00+02:00",
      filesScanned: 1,
      summary,
    };
    const newer: Assessment = {
      id: `assessment-newer-${suffix}`,
      projectId: fixture.projectId,
      // 22:00Z: earlier as text than "23:30…", later as an instant.
      startedAt: "2026-01-01T21:00:00.000Z",
      completedAt: "2026-01-01T22:00:00.000Z",
      filesScanned: 1,
      summary,
      sources: { gitHead: "cafebabe", controlScopeKey: "scope" },
    };
    await insertAssessment(drizzle, older);
    await insertAssessment(drizzle, newer);

    try {
      const [latest] = await listLatestAssessmentForProject(
        drizzle,
        fixture.projectId,
      );
      expect(latest?.id).toBe(newer.id);
      // Source state rides in the payload JSONB (no snapshot table).
      expect(latest?.sources).toEqual({
        gitHead: "cafebabe",
        controlScopeKey: "scope",
      });
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });

  it("finds the newest regression of a control behind newer evidence", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-regressions`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    const change = (n: number, regression: boolean) => ({
      id: `change-${n}-${suffix}`,
      at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
      kind: "requirement_status_changed" as const,
      summary: `change ${n}`,
      projectId: fixture.projectId,
      controlId: fixture.controlId,
      detail: { regression, to: "failed" },
    });
    const rollback = new Error("rollback");
    try {
      await expect(
        drizzle.transaction(async (tx) => {
          await insertEvidenceRecords(tx, [
            change(1, true),
            change(2, true),
            ...Array.from({ length: 150 }, (_, n) => change(n + 3, false)),
          ]);
          const rows = await listLatestRegressionsForProject(
            tx,
            fixture.projectId,
          );
          expect(rows.map((row) => row.summary)).toEqual(["change 2"]);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });
});
