import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runAssessmentJobBatch = vi.hoisted(() => vi.fn());
const nextClaimableAssessmentJobDelayMs = vi.hoisted(() => vi.fn());
const releaseInFlightAssessmentJobs = vi.hoisted(() => vi.fn());

vi.mock("@complyloop/db/postgres", () => ({ getDrizzle: async () => ({}) }));
vi.mock("@complyloop/db/repo/assessment-jobs", () => ({
  nextClaimableAssessmentJobDelayMs,
}));
vi.mock("./assessment-job-lease", () => ({ releaseInFlightAssessmentJobs }));
vi.mock("./assessment-scheduler", () => ({ runAssessmentJobBatch }));

import { drainUntilIdle } from "./assessment-drain";

const options = { limit: 10, concurrency: 2, maxMs: 60_000 };
const idle = { kind: "idle" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  releaseInFlightAssessmentJobs.mockResolvedValue(1);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("drainUntilIdle", () => {
  it("waits for a backed-off retry instead of leaving it to the schedule", async () => {
    runAssessmentJobBatch
      .mockResolvedValueOnce([{ kind: "retrying", jobId: "j1" }, idle])
      .mockResolvedValueOnce([{ kind: "succeeded", jobId: "j1" }, idle]);
    nextClaimableAssessmentJobDelayMs
      .mockResolvedValueOnce(30_000)
      .mockResolvedValueOnce(null);

    const drained = drainUntilIdle(options);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(runAssessmentJobBatch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(drained).resolves.toMatchObject({
      batches: 2,
      budgetExhausted: false,
    });
  });

  it("goes on when every worker came back idle but a job is still waiting", async () => {
    runAssessmentJobBatch
      .mockResolvedValueOnce([idle, idle])
      .mockResolvedValueOnce([{ kind: "succeeded", jobId: "j1" }, idle]);
    nextClaimableAssessmentJobDelayMs
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(null);
    const drained = drainUntilIdle(options);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(drained).resolves.toMatchObject({ batches: 2 });
  });

  it("does not wait past its budget", async () => {
    runAssessmentJobBatch.mockResolvedValue([idle]);
    nextClaimableAssessmentJobDelayMs.mockResolvedValue(120_000);
    await expect(drainUntilIdle(options)).resolves.toMatchObject({
      batches: 1,
    });
  });

  it("hands claimed jobs back when a batch crashes", async () => {
    runAssessmentJobBatch.mockRejectedValue(new Error("connection lost"));
    await expect(drainUntilIdle(options)).rejects.toThrow("connection lost");
    expect(releaseInFlightAssessmentJobs).toHaveBeenCalledWith(
      "Worker stopped: connection lost",
    );
  });
});
