import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { closeDrizzle, getDrizzle } from "../postgres.ts";
import {
  cleanupProjectSliceFixture,
  insertProjectSliceFixture,
} from "../test-fixtures/project-slice-fixture.ts";
import { insertEvidenceRecords } from "./evidence.ts";
import {
  countFindingsByStatusForList,
  countOpenFindingsByControlForProject,
  getFindingById,
  listFindingIdsForQueue,
  listFindingsForProject,
  listFindingsPageForProject,
  upsertFindings,
} from "./findings.ts";
import { listRemediationsForFindings } from "./remediations.ts";

/** Opt-in: needs a migrated Postgres (`DATABASE_URL`). Run via `npm run test:db`. */
const enabled = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!enabled)("findings pagination and bounded loads", () => {
  afterAll(async () => {
    await closeDrizzle();
  });

  it("pages severity-first with exact totals and filters", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-pagination`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    const assessmentId = `assessment-${suffix}`;
    // Fixture seeds two open serious findings; add the severity spread plus
    // one resolved row so ordering, filters, and counts are all exercised.
    const seed = getFindingById;
    const base = await seed(drizzle, fixture.findingOneId);
    if (!base) throw new Error("Expected seeded finding.");
    const extra = (
      id: string,
      severity: "critical" | "moderate" | "minor",
      status: "open" | "resolved" = "open",
    ) => ({ ...base, id, severity, status, assessmentId });
    await upsertFindings(drizzle, [
      extra(`finding-critical-${suffix}`, "critical"),
      extra(`finding-minor-${suffix}`, "minor"),
      extra(`finding-resolved-${suffix}`, "minor", "resolved"),
      {
        ...base,
        id: `finding-runtime-${suffix}`,
        severity: "moderate",
        assessmentId,
        analyzerId: "axe" as const,
      },
    ]);

    try {
      const first = await listFindingsPageForProject(
        drizzle,
        fixture.projectId,
        {
          statuses: ["open"],
          page: 1,
          pageSize: 2,
        },
      );
      expect(first.total).toBe(5);
      expect(first.rows.map((finding) => finding.id)).toEqual([
        `finding-critical-${suffix}`,
        fixture.findingOneId,
      ]);

      const second = await listFindingsPageForProject(
        drizzle,
        fixture.projectId,
        { statuses: ["open"], page: 2, pageSize: 2 },
      );
      expect(second.total).toBe(5);
      expect(second.rows.map((finding) => finding.id)).toEqual([
        fixture.findingTwoId,
        `finding-runtime-${suffix}`,
      ]);

      const serious = await listFindingsPageForProject(
        drizzle,
        fixture.projectId,
        { statuses: ["open"], severity: "serious" },
      );
      expect(serious.total).toBe(2);

      const control = await listFindingsPageForProject(
        drizzle,
        fixture.projectId,
        { controlId: fixture.controlId },
      );
      expect(control.total).toBe(6);

      const hidden = await listFindingsPageForProject(
        drizzle,
        fixture.projectId,
        { statuses: ["open"], excludeControlIds: [fixture.controlId] },
      );
      expect(hidden.total).toBe(0);
      const hiddenCounts = await countFindingsByStatusForList(
        drizzle,
        fixture.projectId,
        { excludeControlIds: [fixture.controlId] },
      );
      expect(hiddenCounts).toMatchObject({ open: 0, resolved: 0 });

      const runtime = await listFindingsPageForProject(
        drizzle,
        fixture.projectId,
        { statuses: ["open"], engine: "runtime" },
      );
      expect(runtime.total).toBe(1);
      expect(runtime.rows.map((finding) => finding.id)).toEqual([
        `finding-runtime-${suffix}`,
      ]);

      const suggested = await listFindingsPageForProject(
        drizzle,
        fixture.projectId,
        { statuses: ["open"], remediation: "suggested" },
      );
      expect(suggested.total).toBe(2);

      const counts = await countFindingsByStatusForList(
        drizzle,
        fixture.projectId,
        {},
      );
      expect(counts).toMatchObject({ open: 5, resolved: 1, dismissed: 0 });
      const criticalCounts = await countFindingsByStatusForList(
        drizzle,
        fixture.projectId,
        { severity: "critical" },
      );
      expect(criticalCounts).toMatchObject({ open: 1, resolved: 0 });

      const byControl = await countOpenFindingsByControlForProject(
        drizzle,
        fixture.projectId,
      );
      expect(byControl.get(fixture.controlId)).toBe(5);
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });

  // The finding page's prev/next queue is ids-only SQL now. It must agree with
  // the paginated list for every SQL-expressible filter, or prev/next would
  // disagree with the list the user came from.
  it("returns the same ids, in the same order, as the paginated list", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-queue`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    const assessmentId = `assessment-${suffix}`;
    const base = await getFindingById(drizzle, fixture.findingOneId);
    if (!base) throw new Error("Expected seeded finding.");
    await upsertFindings(drizzle, [
      {
        ...base,
        id: `queue-critical-${suffix}`,
        severity: "critical",
        assessmentId,
      },
      { ...base, id: `queue-minor-${suffix}`, severity: "minor", assessmentId },
      {
        ...base,
        id: `queue-runtime-${suffix}`,
        severity: "moderate",
        assessmentId,
        analyzerId: "axe" as const,
      },
    ]);

    const cases: Array<{
      label: string;
      filters: Parameters<typeof listFindingsPageForProject>[2];
      queue: Parameters<typeof listFindingIdsForQueue>[2];
    }> = [
      {
        label: "open tab",
        filters: { statuses: ["open"] },
        queue: { statuses: ["open"] },
      },
      {
        label: "severity",
        filters: { statuses: ["open"], severity: "serious" },
        queue: { statuses: ["open"], severity: "serious" },
      },
      {
        label: "control",
        filters: { statuses: ["open"], controlId: fixture.controlId },
        queue: { statuses: ["open"], controlId: fixture.controlId },
      },
      {
        label: "engine",
        filters: { statuses: ["open"], engine: "runtime" },
        queue: { statuses: ["open"], engine: "runtime" },
      },
      {
        label: "remediation",
        filters: { statuses: ["open"], remediation: "suggested" },
        queue: { statuses: ["open"], remediation: "suggested" },
      },
      {
        label: "preset scope",
        filters: { statuses: ["open"], controlIds: [fixture.controlId] },
        queue: { statuses: ["open"], controlIds: [fixture.controlId] },
      },
    ];

    try {
      for (const { label, filters, queue } of cases) {
        const page = await listFindingsPageForProject(
          drizzle,
          fixture.projectId,
          { ...filters, pageSize: 100 },
        );
        const ids = await listFindingIdsForQueue(
          drizzle,
          fixture.projectId,
          queue,
        );
        expect(ids, label).toEqual(page.rows.map((finding) => finding.id));
      }
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });

  it("caps full loads least-severe-first and scopes remediations", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-bounded`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    const assessmentId = `assessment-${suffix}`;
    const base = await getFindingById(drizzle, fixture.findingOneId);
    if (!base) throw new Error("Expected seeded finding.");
    await upsertFindings(drizzle, [
      {
        ...base,
        id: `finding-critical-${suffix}`,
        severity: "critical",
        assessmentId,
      },
      {
        ...base,
        id: `finding-minor-${suffix}`,
        severity: "minor",
        assessmentId,
      },
    ]);

    try {
      const capped = await listFindingsForProject(drizzle, fixture.projectId, {
        statuses: ["open"],
        limit: 2,
      });
      expect(capped.map((finding) => finding.id)).toEqual([
        `finding-critical-${suffix}`,
        fixture.findingOneId,
      ]);

      const scoped = await listRemediationsForFindings(drizzle, [
        fixture.findingOneId,
      ]);
      expect(scoped.map((remediation) => remediation.id)).toEqual([
        fixture.remediationOneId,
      ]);
      expect(await listRemediationsForFindings(drizzle, [])).toEqual([]);
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });

  it("writes more rows than one statement can hold", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-bulk`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    try {
      const base = (await getFindingById(drizzle, fixture.findingOneId))!;
      const rows = 7_000;
      const ids = Array.from({ length: rows }, (_, n) => `bulk-${n}-${suffix}`);
      const rollback = new Error("rollback");
      await expect(
        drizzle.transaction(async (tx) => {
          await upsertFindings(
            tx,
            ids.map((id) => ({ ...base, id })),
          );
          await insertEvidenceRecords(
            tx,
            ids.map((id) => ({
              id,
              kind: "finding" as const,
              summary: id,
              projectId: fixture.projectId,
              at: new Date().toISOString(),
            })),
          );
          const { open } = await countFindingsByStatusForList(
            tx,
            fixture.projectId,
          );
          expect(open).toBeGreaterThanOrEqual(rows);
          const evidence = await tx.execute(
            sql`SELECT count(*)::int AS n FROM evidence WHERE project_id = ${fixture.projectId} AND id LIKE 'bulk-%'`,
          );
          expect(evidence[0]?.n).toBe(rows);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  }, 60_000);

  it("searches reason, location and matching controls, taking the text literally", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-search`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    const base = await getFindingById(drizzle, fixture.findingOneId);
    if (!base) throw new Error("Expected seeded finding.");
    const seeded = {
      source: {
        ...base,
        reason: "Width is 100% of nothing",
        location: {
          kind: "source" as const,
          filePath: "src/Hero_Banner.tsx",
          line: 42,
          column: 1,
          span: { start: 0, end: 5 },
          snippet: "<img>",
        },
      },
      dom: {
        ...base,
        controlId: `other-${suffix}`,
        reason: "Plain",
        location: {
          kind: "dom" as const,
          url: "https://shop.test/cart",
          selector: "main > button",
          snippet: "<button>",
        },
      },
    };
    const id = (name: string) => `${name}-${suffix}`;
    await upsertFindings(
      drizzle,
      Object.entries(seeded).map(([name, row]) => ({ ...row, id: id(name) })),
    );
    const search = (text: string, matchingControlIds: string[] = []) =>
      listFindingIdsForQueue(drizzle, fixture.projectId, {
        search: { text, matchingControlIds },
      });
    try {
      expect(await search("hero_banner.tsx:42")).toEqual([id("source")]);
      expect(await search("100%")).toEqual([id("source")]);
      expect(await search("hero%banner")).toEqual([]);
      expect(await search("/cart › main")).toEqual([id("dom")]);
      expect(await search("no such text", [`other-${suffix}`])).toEqual([
        id("dom"),
      ]);
      const page = await listFindingsPageForProject(
        drizzle,
        fixture.projectId,
        { search: { text: "HERO", matchingControlIds: [] } },
      );
      expect(page.total).toBe(1);
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });
});
