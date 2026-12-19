import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { closeDrizzle, getDrizzle } from "@complyloop/db/postgres";
import {
  getAiReviewById,
  insertAiReview,
} from "@complyloop/db/repo/requirement-ai-reviews";
import {
  cleanupProjectSliceFixture,
  insertProjectSliceFixture,
} from "@complyloop/db/test-fixtures/project-slice-fixture";

import { testAiConfig } from "@/test-fixtures/ai-config";

const capture = vi.hoisted(() => vi.fn());
const draft = vi.hoisted(() => vi.fn());
const aiConfig = vi.hoisted(() => vi.fn());

vi.mock("@complyloop/analysis-core/runtime/review-capture", () => ({
  captureReviewPack: capture,
}));
vi.mock("@/ai/requirement-review", async (importActual) => ({
  ...(await importActual<typeof import("@/ai/requirement-review")>()),
  draftRequirementReview: draft,
}));
vi.mock("../ai/ai-config", () => ({ prepareOrgOwnAiCall: aiConfig }));
vi.mock("@/auth", () => ({ auth: vi.fn() }));

import {
  failQueuedReview,
  runRequirementReviewJob,
} from "./requirement-review-worker";

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const CONTROL_ID = "ctl-page-title-relevant";

const item = {
  id: "i1",
  pageUrl: "https://example.com/",
  selector: "html",
  snippet: "<html>",
  fields: { title: "Home" },
};

describe.skipIf(!enabled)("requirement review worker", () => {
  afterAll(async () => {
    await closeDrizzle();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    aiConfig.mockResolvedValue(testAiConfig());
    capture.mockResolvedValue({
      items: [item],
      images: new Map(),
      pagesVisited: 1,
      failures: [],
    });
    draft.mockResolvedValue({
      verdict: "looks_ok",
      confidence: "high",
      reasoning: "Fine.",
      observations: [],
    });
  });

  async function queued(projectId: string, id: string, createdAt: string) {
    const review: RequirementAiReview = {
      id,
      projectId,
      requirementId: "req-w",
      controlId: CONTROL_ID,
      status: "queued",
      featureId: "requirement-review/v1",
      createdAt,
    };
    await insertAiReview(await getDrizzle(), review);
    return review;
  }

  it("drafts, supersedes the older draft, reuses an unchanged pack, and records failures", async () => {
    const drizzle = await getDrizzle();
    const fixture = await insertProjectSliceFixture(
      drizzle,
      `${Date.now()}-worker`,
    );
    try {
      await queued(
        fixture.projectId,
        `${fixture.projectId}-a`,
        "2026-01-01T00:00:00.000Z",
      );
      await runRequirementReviewJob(`${fixture.projectId}-a`);
      const first = await getAiReviewById(drizzle, `${fixture.projectId}-a`);
      expect(first).toMatchObject({
        status: "ready",
        verdict: "looks_ok",
        model: "acme/zero-retention-model",
      });
      expect(first?.packHash).toMatch(/^[0-9a-f]{64}$/);
      expect(draft).toHaveBeenCalledTimes(1);

      await queued(
        fixture.projectId,
        `${fixture.projectId}-b`,
        "2026-01-02T00:00:00.000Z",
      );
      await runRequirementReviewJob(`${fixture.projectId}-b`);
      expect(draft).toHaveBeenCalledTimes(1);
      const second = await getAiReviewById(drizzle, `${fixture.projectId}-b`);
      expect(second).toMatchObject({ status: "ready", verdict: "looks_ok" });
      expect(
        (await getAiReviewById(drizzle, `${fixture.projectId}-a`))?.status,
      ).toBe("superseded");

      await queued(
        fixture.projectId,
        `${fixture.projectId}-c`,
        "2026-01-03T00:00:00.000Z",
      );
      capture.mockResolvedValue({
        items: [],
        images: new Map(),
        pagesVisited: 0,
        failures: [{ url: "https://example.com/", error: "down" }],
      });
      await runRequirementReviewJob(`${fixture.projectId}-c`);
      expect(
        (await getAiReviewById(drizzle, `${fixture.projectId}-c`))?.status,
      ).toBe("failed");

      await queued(
        fixture.projectId,
        `${fixture.projectId}-d`,
        "2026-01-04T00:00:00.000Z",
      );
      aiConfig.mockRejectedValue(new PublicError("No org key."));
      await runRequirementReviewJob(`${fixture.projectId}-d`);
      expect(
        await getAiReviewById(drizzle, `${fixture.projectId}-d`),
      ).toMatchObject({
        status: "failed",
        error: "No org key.",
      });

      await queued(
        fixture.projectId,
        `${fixture.projectId}-e`,
        "2026-01-05T00:00:00.000Z",
      );
      await failQueuedReview(`${fixture.projectId}-e`);
      expect(
        (await getAiReviewById(drizzle, `${fixture.projectId}-e`))?.status,
      ).toBe("failed");
      await runRequirementReviewJob(`${fixture.projectId}-e`);
    } finally {
      await cleanupProjectSliceFixture(drizzle, fixture);
    }
  });
});
