import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadRequirementsView } from "./requirements-view";

const requirement = (controlId: string, status: string) => ({
  id: `req-${controlId}`,
  projectId: "p1",
  controlId,
  status,
  determination: "automated",
  updatedAt: "2026-12-22T10:00:00.000Z",
});

const requirements = [
  requirement("ctl-page-title-relevant", "unable_to_verify"),
  requirement("ctl-label-relevant", "passed"),
  requirement("ctl-img-alt-relevant", "unable_to_verify"),
  requirement("ctl-css-animation", "needs_review"),
];

const latestAiReviewsByControl = vi.hoisted(() => vi.fn());

vi.mock("@complyloop/db/postgres", () => ({ getDrizzle: async () => ({}) }));
vi.mock("@complyloop/db/repo/findings", () => ({
  countOpenFindingsByControlForProject: async () => new Map(),
  countOpenFindingsDetectedAfter: async () => new Map(),
}));
vi.mock("@complyloop/db/repo/requirement-ai-reviews", () => ({
  latestAiReviewsByControl: (...args: unknown[]) =>
    latestAiReviewsByControl(...args),
}));
vi.mock("@/server/workspace/project-page", () => ({
  loadProjectPage: async () => ({
    project: {
      id: "p1",
      orgId: "o1",
      name: "Shop",
      defaultPresetId: "preset-rgaa-full",
    },
    caps: { canDecide: true },
  }),
}));
vi.mock("@/server/workspace/project-runtime", () => ({
  getProjectRuntime: async () => ({ requirements }),
}));
vi.mock("../ai/ai-config", () => ({
  aiStatusForOrg: async () => ({ available: true, source: "org" }),
}));

async function shown(params: Record<string, string>): Promise<string[]> {
  const view = await loadRequirementsView("p1", params);
  return view.pageRequirements.map((row) => row.controlId).sort();
}

beforeEach(() => {
  latestAiReviewsByControl.mockResolvedValue(
    new Map([["ctl-page-title-relevant", { status: "ready" }]]),
  );
});

describe("loadRequirementsView filters", () => {
  it("lists everything without filters", async () => {
    expect(await shown({})).toHaveLength(4);
  });

  it("filters by topic", async () => {
    expect(await shown({ topic: "images" })).toEqual(["ctl-img-alt-relevant"]);
  });

  it("filters by AI review", async () => {
    expect(await shown({ ai: "available" })).toEqual([
      "ctl-img-alt-relevant",
      "ctl-label-relevant",
      "ctl-page-title-relevant",
    ]);
    expect(await shown({ ai: "undecided" })).toEqual([
      "ctl-page-title-relevant",
    ]);
  });

  it("filters by what blocks verification", async () => {
    expect(await shown({ need: "person" })).toEqual([
      "ctl-img-alt-relevant",
      "ctl-page-title-relevant",
    ]);
  });

  it("combines filters", async () => {
    expect(await shown({ ai: "available", status: "passed" })).toEqual([
      "ctl-label-relevant",
    ]);
  });

  it("searches both reference codes", async () => {
    expect(await shown({ q: "wcag 2.4.2" })).toEqual([
      "ctl-page-title-relevant",
    ]);
    expect(await shown({ q: "RGAA 8.6" })).toEqual(["ctl-page-title-relevant"]);
  });

  it("counts each status under the other filters", async () => {
    const view = await loadRequirementsView("p1", {
      ai: "available",
      status: "passed",
    });
    expect(view.statusCounts).toMatchObject({
      passed: 1,
      unable_to_verify: 2,
      needs_review: 0,
    });
  });
});
