import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { closeDrizzle, getDrizzle } from "../postgres";
import {
  appendJobEvent,
  jobIdsByAssessment,
  listJobEvents,
} from "./assessment-job-events";
import { prunePipelineRetention, RETENTION_DEFAULTS } from "./retention";

const enabled = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!enabled)("assessment job events", () => {
  afterAll(async () => {
    await closeDrizzle();
  });

  it("lists after a cursor, per project, and goes with the project", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-events`;
    const orgId = `org-${suffix}`;
    const projectId = `proj-${suffix}`;
    const jobId = crypto.randomUUID();
    await drizzle.execute(sql`
      INSERT INTO organizations (id, slug, payload)
      VALUES (${orgId}, ${`slug-${suffix}`}, '{}'::jsonb)
    `);
    await drizzle.execute(sql`
      INSERT INTO projects (id, name, owner_user_id, org_id, payload)
      VALUES (${projectId}, 'events', 'user', ${orgId}, '{}'::jsonb)
    `);
    const base = { jobId, projectId, attempt: 1 };
    await appendJobEvent(drizzle, {
      ...base,
      kind: "stage",
      detail: { stage: "ast" },
    });
    await appendJobEvent(drizzle, {
      ...base,
      kind: "done",
      detail: { assessmentId: "a1" },
    });
    // Evidence is append-only, so this row outlives the test.
    await drizzle.execute(sql`
      INSERT INTO evidence (id, at, kind, summary, project_id, assessment_id, detail)
      VALUES (${`ev-${suffix}`}, now(), 'assessment_job', 'done', ${projectId},
        'a1', ${JSON.stringify({ jobId })}::jsonb)
    `);

    const [first, second] = await listJobEvents(drizzle, projectId, jobId);
    expect([first?.kind, second?.kind]).toEqual(["stage", "done"]);
    expect(
      await listJobEvents(drizzle, projectId, jobId, first?.id),
    ).toHaveLength(1);
    expect(await listJobEvents(drizzle, "other", jobId)).toEqual([]);
    expect((await jobIdsByAssessment(drizzle, projectId)).get("a1")).toBe(
      jobId,
    );

    await drizzle.execute(sql`
      UPDATE assessment_job_events SET at = now() - interval '8 days'
      WHERE project_id = ${projectId} AND kind = 'stage'
    `);
    await prunePipelineRetention(drizzle, {
      ...RETENTION_DEFAULTS,
      projectIds: [projectId],
    });
    expect(await listJobEvents(drizzle, projectId, jobId)).toHaveLength(1);

    await drizzle.execute(sql`DELETE FROM projects WHERE id = ${projectId}`);
    expect(await listJobEvents(drizzle, projectId, jobId)).toEqual([]);
    await drizzle.execute(sql`DELETE FROM organizations WHERE id = ${orgId}`);
  });
});
