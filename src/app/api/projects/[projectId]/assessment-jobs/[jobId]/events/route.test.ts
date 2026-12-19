import { describe, expect, it, vi } from "vitest";

import { RateLimitError } from "@/server/rate-limit";

import { GET } from "./route";

const loadAssessmentRun = vi.hoisted(() => vi.fn());
const viewerCanViewProject = vi.hoisted(() => vi.fn());
const assertJobPollRateLimit = vi.hoisted(() => vi.fn());

vi.mock("@/server/assessment/assessment-run", () => ({
  loadAssessmentRun: (...args: unknown[]) => loadAssessmentRun(...args),
}));
vi.mock("@/server/workspace/workspace", () => ({
  viewerCanViewProject: (...args: unknown[]) => viewerCanViewProject(...args),
}));
vi.mock("@/server/auth-session", () => ({
  getSession: async () => ({ user: { id: "user-1" } }),
}));
vi.mock("@/server/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/rate-limit")>()),
  assertJobPollRateLimit: (...args: unknown[]) =>
    assertJobPollRateLimit(...args),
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

  it("returns 429 when the poll limit is spent", async () => {
    viewerCanViewProject.mockResolvedValue(true);
    assertJobPollRateLimit.mockRejectedValueOnce(new RateLimitError());
    expect((await get()).status).toBe(429);
  });
});
