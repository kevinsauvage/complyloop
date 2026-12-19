import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RunTimeline } from "./run-timeline";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const job = {
  id: "j1",
  projectId: "p1",
  status: "running" as const,
  trigger: "manual" as const,
  payload: {},
  attempts: 1,
  maxAttempts: 3,
  availableAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("RunTimeline", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps polling after a failed request", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(Response.json({ job, events: [] }));
    vi.stubGlobal("fetch", fetch);
    render(
      <RunTimeline
        projectId="p1"
        jobId="j1"
        initialJob={job}
        initialEvents={[]}
        labels={{}}
        projectName="Site"
        routes={[]}
      />,
    );

    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.getByText(/Could not refresh/)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.queryByText(/Could not refresh/)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
