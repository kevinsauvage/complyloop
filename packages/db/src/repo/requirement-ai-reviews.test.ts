import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";

import { closeDrizzle, getDrizzle } from "../postgres";
import {
  getAiReviewById,
  insertAiReview,
  latestAiReviewsByControl,
  listAiReviewsForRequirement,
  updateAiReview,
} from "./requirement-ai-reviews";
import { prunePipelineRetention, RETENTION_DEFAULTS } from "./retention";

const enabled = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!enabled)("requirement AI reviews", () => {
  afterAll(async () => {
    await closeDrizzle();
  });

  it("stores, updates, lists newest first and goes with the project", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-review`;
    const orgId = `org-${suffix}`;
    const projectId = `proj-${suffix}`;
    await drizzle.execute(sql`
      INSERT INTO organizations (id, slug, payload)
      VALUES (${orgId}, ${`slug-${suffix}`}, '{}'::jsonb)
    `);
    await drizzle.execute(sql`
      INSERT INTO projects (id, name, owner_user_id, org_id, payload)
      VALUES (${projectId}, 'reviews', 'user', ${orgId}, '{}'::jsonb)
    `);
    const review = (id: string, createdAt: string): RequirementAiReview => ({
      id,
      projectId,
      requirementId: "req-1",
      controlId: "ctl-img-alt-relevant",
      status: "queued",
      featureId: "requirement-review/v1",
      createdAt,
    });
    await insertAiReview(drizzle, review("r-old", "2026-01-01T00:00:00.000Z"));
    await insertAiReview(drizzle, review("r-new", "2026-02-01T00:00:00.000Z"));
    const queued = await getAiReviewById(drizzle, "r-new");
    expect(queued?.status).toBe("queued");

    await updateAiReview(drizzle, {
      ...review("r-new", "2026-02-01T00:00:00.000Z"),
      status: "ready",
      verdict: "looks_wrong",
    });
    expect(
      (await listAiReviewsForRequirement(drizzle, projectId, "req-1")).map(
        (r) => [r.id, r.status],
      ),
    ).toEqual([
      ["r-new", "ready"],
      ["r-old", "queued"],
    ]);
    const latest = await latestAiReviewsByControl(drizzle, projectId, [
      "ctl-img-alt-relevant",
    ]);
    expect(latest.get("ctl-img-alt-relevant")?.id).toBe("r-new");

    await expect(
      drizzle.execute(sql`
        UPDATE requirement_ai_reviews SET status = 'bogus' WHERE id = 'r-old'
      `),
    ).rejects.toThrow();

    await updateAiReview(drizzle, {
      ...review("r-old", "2025-01-01T00:00:00.000Z"),
      status: "superseded",
    });
    await insertAiReview(drizzle, {
      ...review("r-kept", "2025-01-01T00:00:00.000Z"),
      status: "accepted",
    });
    await prunePipelineRetention(drizzle, {
      ...RETENTION_DEFAULTS,
      projectIds: [projectId],
    });
    expect(await getAiReviewById(drizzle, "r-old")).toBeUndefined();
    expect(await getAiReviewById(drizzle, "r-kept")).toBeDefined();
    expect(await getAiReviewById(drizzle, "r-new")).toBeDefined();

    await drizzle.execute(sql`DELETE FROM projects WHERE id = ${projectId}`);
    expect(await getAiReviewById(drizzle, "r-kept")).toBeUndefined();
    await drizzle.execute(sql`DELETE FROM organizations WHERE id = ${orgId}`);
  });
});
