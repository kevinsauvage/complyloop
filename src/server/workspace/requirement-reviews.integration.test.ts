import { AsyncLocalStorage } from "node:async_hooks";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";
import { closeDrizzle, getDrizzle } from "@complyloop/db/postgres";
import { listOpenFindingsForControls } from "@complyloop/db/repo/findings";
import { getProjectById, updateProject } from "@complyloop/db/repo/projects";
import {
  getAiReviewById,
  insertAiReview,
} from "@complyloop/db/repo/requirement-ai-reviews";
import {
  getRequirementById,
  upsertRequirements,
} from "@complyloop/db/repo/requirements";
import {
  cleanupProjectSliceFixture,
  insertProjectSliceFixture,
} from "@complyloop/db/test-fixtures/project-slice-fixture";

import { initialActionState } from "@/core/actions/action-state";

const auth = vi.hoisted(() => vi.fn());
const readActiveOrgCookie = vi.hoisted(() => vi.fn());

vi.mock("@/auth", () => ({ auth }));
vi.mock("./active-cookies", () => ({ readActiveOrgCookie }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));

import {
  decideRequirementReviewAction,
  requestRequirementReviewAction,
} from "../actions/requirement-reviews";
import { markRequirementPassedAction } from "../actions/requirements";

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const CONTROL_ID = "ctl-img-alt-relevant";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

describe.skipIf(!enabled)("requirement AI review decisions", () => {
  afterAll(async () => {
    await closeDrizzle();
  });
  beforeEach(() => vi.clearAllMocks());

  async function setup(verdict: "looks_ok" | "looks_wrong" | "unsure") {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const fixture = await insertProjectSliceFixture(drizzle, suffix);
    auth.mockResolvedValue({
      user: { id: fixture.userId, login: fixture.githubLogin },
    });
    readActiveOrgCookie.mockResolvedValue(fixture.orgId);
    const requirementId = `req-review-${suffix}`;
    await upsertRequirements(drizzle, [
      {
        id: requirementId,
        projectId: fixture.projectId,
        controlId: CONTROL_ID,
        status: "unable_to_verify",
        determination: "automated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    const review: RequirementAiReview = {
      id: `review-${suffix}`,
      projectId: fixture.projectId,
      requirementId,
      controlId: CONTROL_ID,
      status: "ready",
      featureId: "requirement-review/v1",
      createdAt: "2026-02-01T00:00:00.000Z",
      completedAt: "2026-02-01T00:01:00.000Z",
      model: "acme/model",
      verdict,
      confidence: "high",
      reasoning: "The alternative says 'image'.",
      pack: [
        {
          id: "i1",
          pageUrl: "https://example.com/",
          selector: "img",
          snippet: "<img>",
          fields: { alt: "image" },
        },
      ],
      observations: [{ itemId: "i1", ok: false, note: "Generic alt." }],
    };
    await insertAiReview(drizzle, review);
    return { drizzle, fixture, review, requirementId };
  }

  async function teardown(
    drizzle: Awaited<ReturnType<typeof getDrizzle>>,
    fixture: Awaited<ReturnType<typeof setup>>["fixture"],
  ) {
    // Evidence is append-only, so these rows outlive the test.
    await cleanupProjectSliceFixture(drizzle, fixture);
  }

  it("accepting looks_wrong raises a finding, fails the requirement, and a human pass closes it", async () => {
    const { drizzle, fixture, review, requirementId } =
      await setup("looks_wrong");
    try {
      const accepted = await decideRequirementReviewAction(
        review.id,
        initialActionState,
        form({ decision: "accept", note: "Confirmed on the page." }),
      );
      expect(accepted.ok).toBe(true);
      expect((await getRequirementById(drizzle, requirementId))?.status).toBe(
        "failed",
      );
      const open = await listOpenFindingsForControls(
        drizzle,
        fixture.projectId,
        [CONTROL_ID],
      );
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({
        analyzerId: "human-review",
        checkId: "human-review",
        kind: "violation",
      });
      expect((await getAiReviewById(drizzle, review.id))?.status).toBe(
        "accepted",
      );

      const again = await decideRequirementReviewAction(
        review.id,
        initialActionState,
        form({ decision: "reject", note: "Too late." }),
      );
      expect(again.ok).toBe(false);

      const passed = await markRequirementPassedAction(
        requirementId,
        initialActionState,
        form({ note: "Fixed and rechecked." }),
      );
      expect(passed.ok).toBe(true);
      expect((await getRequirementById(drizzle, requirementId))?.status).toBe(
        "passed",
      );
      expect(
        await listOpenFindingsForControls(drizzle, fixture.projectId, [
          CONTROL_ID,
        ]),
      ).toHaveLength(0);
    } finally {
      await teardown(drizzle, fixture);
    }
  });

  it("accepting looks_ok records a human pass linked to the review", async () => {
    const { drizzle, fixture, review, requirementId } = await setup("looks_ok");
    try {
      const result = await decideRequirementReviewAction(
        review.id,
        initialActionState,
        form({ decision: "accept", note: "I checked it too." }),
      );
      expect(result.ok).toBe(true);
      const requirement = await getRequirementById(drizzle, requirementId);
      expect(requirement?.status).toBe("passed");
      expect(requirement?.humanPass?.note).toContain(review.id);
    } finally {
      await teardown(drizzle, fixture);
    }
  });

  it("rejecting changes nothing but the review; an unsure draft cannot be accepted", async () => {
    const { drizzle, fixture, review, requirementId } = await setup("unsure");
    try {
      const refused = await decideRequirementReviewAction(
        review.id,
        initialActionState,
        form({ decision: "accept", note: "Yes." }),
      );
      expect(refused.ok).toBe(false);
      const rejected = await decideRequirementReviewAction(
        review.id,
        initialActionState,
        form({ decision: "reject", note: "Not useful." }),
      );
      expect(rejected.ok).toBe(true);
      expect((await getRequirementById(drizzle, requirementId))?.status).toBe(
        "unable_to_verify",
      );
      expect((await getAiReviewById(drizzle, review.id))?.status).toBe(
        "rejected",
      );
    } finally {
      await teardown(drizzle, fixture);
    }
  });

  it("handles more simultaneous requests than the pool has connections", async () => {
    const setups = await Promise.all([
      setup("unsure"),
      setup("unsure"),
      setup("unsure"),
      setup("unsure"),
    ]);
    const drizzle = setups[0]!.drizzle;
    try {
      for (const { fixture } of setups) {
        const project = await getProjectById(drizzle, fixture.projectId);
        await updateProject(drizzle, {
          ...project!,
          runtimeBaseUrl: "https://example.test",
        });
      }
      const signedIn = new AsyncLocalStorage<unknown>();
      auth.mockImplementation(async () => signedIn.getStore());
      // Each caller signs in as its own fixture's owner.
      const results = setups.map(({ fixture, requirementId }) => {
        const user = { id: fixture.userId, login: fixture.githubLogin };
        return signedIn.run({ user }, () =>
          requestRequirementReviewAction(
            requirementId,
            initialActionState,
            form({}),
          ),
        );
      });
      // No organization key is set, so each is refused: only the lookup matters here.
      for (const result of await Promise.all(results)) {
        expect(result.ok).toBe(false);
        expect(result.message).toMatch(/key/i);
      }
    } finally {
      for (const { fixture } of setups) await teardown(drizzle, fixture);
    }
  }, 8_000);
});
