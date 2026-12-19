import { afterEach, describe, expect, it, vi } from "vitest";

import { createJobProgress } from "./assessment-job-progress";
import type { AssessmentJob } from "./assessment-jobs";

const appendJobEvent = vi.hoisted(() => vi.fn());

vi.mock("@complyloop/db/postgres", () => ({ getDrizzle: async () => ({}) }));
vi.mock("@complyloop/db/repo/assessment-job-events", () => ({
  appendJobEvent: (...args: unknown[]) => appendJobEvent(...args),
}));
vi.mock("../observability", () => ({ reportWarning: vi.fn() }));

const job = { id: "j1", projectId: "p1", attempts: 1 } as AssessmentJob;
const stage = (name: string) => ({
  kind: "stage" as const,
  detail: { stage: name },
});

describe("createJobProgress", () => {
  afterEach(() => {
    vi.useRealTimers();
    appendJobEvent.mockReset();
  });

  it("writes in order and carries on after a failed write", async () => {
    appendJobEvent.mockRejectedValueOnce(new Error("down"));
    const progress = createJobProgress(job);
    progress.emit(stage("checkout"));
    progress.emit(stage("ast"));
    await progress.flush();

    expect(appendJobEvent.mock.calls.map((call) => call[1].detail)).toEqual([
      { stage: "checkout" },
      { stage: "ast" },
    ]);
  });

  it("stops waiting for a stuck write", async () => {
    vi.useFakeTimers();
    appendJobEvent.mockReturnValue(new Promise(() => {}));
    const progress = createJobProgress(job);
    progress.emit(stage("checkout"));
    const flushed = vi.fn();
    void progress.flush().then(flushed);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(flushed).toHaveBeenCalled();
  });
});
