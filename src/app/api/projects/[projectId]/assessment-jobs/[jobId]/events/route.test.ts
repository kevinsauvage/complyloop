import { describe, expect, it, vi } from "vitest";

import { GET } from "./route";

const loadAssessmentRun = vi.hoisted(() => vi.fn());
const viewerCanViewProject = vi.hoisted(() => vi.fn());

vi.mock("@/server/assessment/assessment-run", () => ({
  loadAssessmentRun: (...args: unknown[]) => loadAssessmentRun(...args),
}));
vi.mock("@/server/workspace/workspace", () => ({
  viewerCanViewProject: (...args: unknown[]) => viewerCanViewProject(...args),
}));

const jobId = "0e4a2c1e-6f0b-4d3a-9d57-0a4a8a0b9c11";
const get = (query = "") =>
  GET(new Request(`http://localhost/x${query}`), {
    params: Promise.resolve({ projectId: "p1", jobId }),
  });

describe("GET assessment job events", () => {
  it("returns 404 when the viewer cannot see the project", async () => {
    viewerCanViewProject.mockResolvedValue(false);
    expect((await get()).status).toBe(404);
    expect(loadAssessmentRun).not.toHaveBeenCalled();
  });

  it("returns 404 for a job that is not the project's", async () => {
    viewerCanViewProject.mockResolvedValue(true);
    loadAssessmentRun.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
  });

  it("passes the cursor through", async () => {
    viewerCanViewProject.mockResolvedValue(true);
    loadAssessmentRun.mockResolvedValue({ job: null, events: [] });
    expect((await get("?after=7")).status).toBe(200);
    expect(loadAssessmentRun).toHaveBeenCalledWith("p1", jobId, 7);
  });
});
