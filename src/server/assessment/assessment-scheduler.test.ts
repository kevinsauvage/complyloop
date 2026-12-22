import { beforeEach, describe, expect, it, vi } from "vitest";

const processNextAssessmentJob = vi.hoisted(() => vi.fn());
const pruneRateLimitBuckets = vi.hoisted(() => vi.fn());

vi.mock("./assessment-worker", () => ({
  processNextAssessmentJob: (...args: unknown[]) =>
    processNextAssessmentJob(...args),
}));

vi.mock("../rate-limit", () => ({
  pruneRateLimitBuckets: (...args: unknown[]) => pruneRateLimitBuckets(...args),
}));

import { runAssessmentJobBatch } from "./assessment-scheduler";

describe("runAssessmentJobBatch", () => {
  beforeEach(() => {
    processNextAssessmentJob.mockReset();
    pruneRateLimitBuckets.mockReset();
    pruneRateLimitBuckets.mockResolvedValue(0);
  });

  it("runs sequentially and stops on the first idle", async () => {
    processNextAssessmentJob
      .mockResolvedValueOnce({ kind: "succeeded", jobId: "j1" })
      .mockResolvedValueOnce({ kind: "idle" });

    const results = await runAssessmentJobBatch(5);

    expect(processNextAssessmentJob).toHaveBeenCalledTimes(2);
    expect(results.map((result) => result.kind)).toEqual(["succeeded", "idle"]);
  });

  it("runs a bounded pool without exceeding the limit", async () => {
    processNextAssessmentJob.mockResolvedValue({
      kind: "succeeded",
      jobId: "j",
    });

    const results = await runAssessmentJobBatch({ limit: 3, concurrency: 2 });

    expect(processNextAssessmentJob).toHaveBeenCalledTimes(3);
    expect(results).toHaveLength(3);
  });

  it("stops the pool on an idle claim", async () => {
    processNextAssessmentJob.mockResolvedValue({ kind: "idle" });

    const results = await runAssessmentJobBatch({ limit: 2, concurrency: 2 });

    expect(processNextAssessmentJob).toHaveBeenCalledTimes(2);
    expect(results.every((result) => result.kind === "idle")).toBe(true);
  });

  it("claims a job that only became free when the scan before it ended", async () => {
    let finishScan!: () => void;
    const scanning = new Promise<void>((resolve) => {
      finishScan = resolve;
    });
    processNextAssessmentJob
      .mockImplementationOnce(async () => {
        await scanning;
        return { kind: "succeeded", jobId: "j1" };
      })
      .mockImplementationOnce(async () => {
        setTimeout(finishScan);
        return { kind: "idle" };
      })
      .mockResolvedValueOnce({ kind: "succeeded", jobId: "j2" })
      .mockResolvedValue({ kind: "idle" });

    const results = await runAssessmentJobBatch({ limit: 10, concurrency: 2 });

    expect(results).toContainEqual({ kind: "succeeded", jobId: "j2" });
    expect(results.at(-1)).toEqual({ kind: "idle" });
  });

  it("prunes rate-limit buckets once per batch and survives prune failure", async () => {
    processNextAssessmentJob.mockResolvedValue({ kind: "idle" });

    await runAssessmentJobBatch(5);

    expect(pruneRateLimitBuckets).toHaveBeenCalledTimes(1);

    pruneRateLimitBuckets.mockRejectedValueOnce(new Error("db down"));
    await expect(runAssessmentJobBatch(1)).resolves.toHaveLength(1);
    expect(processNextAssessmentJob).toHaveBeenCalled();
  });

  it("skips the prunes when the drain asks for it", async () => {
    processNextAssessmentJob.mockResolvedValue({ kind: "idle" });

    await runAssessmentJobBatch({ limit: 1, prune: false });

    expect(pruneRateLimitBuckets).not.toHaveBeenCalled();
  });

  it("claims nothing once the drain deadline has passed", async () => {
    processNextAssessmentJob.mockResolvedValue({
      kind: "succeeded",
      jobId: "j",
    });

    const sequential = await runAssessmentJobBatch({
      limit: 5,
      deadlineAt: Date.now() - 1,
    });
    const pooled = await runAssessmentJobBatch({
      limit: 5,
      concurrency: 2,
      deadlineAt: Date.now() - 1,
    });

    expect(sequential).toEqual([]);
    expect(pooled).toEqual([]);
    expect(processNextAssessmentJob).not.toHaveBeenCalled();
  });
});
