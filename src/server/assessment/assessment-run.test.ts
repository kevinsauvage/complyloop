import { describe, expect, it, vi } from "vitest";

import { loadAssessmentRun } from "./assessment-run";

const listJobEvents = vi.hoisted(() => vi.fn());

vi.mock("@complyloop/db/postgres", () => ({ getDrizzle: async () => ({}) }));
vi.mock("@complyloop/db/repo/assessment-jobs", () => ({
  isAssessmentJobId: () => true,
  findAssessmentJobById: async () => ({ id: "j1", projectId: "other" }),
}));
vi.mock("@complyloop/db/repo/assessment-job-events", () => ({
  listJobEvents: (...args: unknown[]) => listJobEvents(...args),
}));

describe("loadAssessmentRun", () => {
  it("hides another project's job without reading its log", async () => {
    await expect(loadAssessmentRun("p1", "j1")).resolves.toBeNull();
    expect(listJobEvents).not.toHaveBeenCalled();
  });
});
