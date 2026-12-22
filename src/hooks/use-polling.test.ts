import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePolling } from "./use-polling";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function poll(active = true) {
  const onData = vi.fn();
  const onError = vi.fn();
  const view = renderHook(
    (props: { active: boolean }) =>
      usePolling(props.active, { url: () => "/jobs", onData, onError }),
    { initialProps: { active } },
  );
  return { ...view, onData, onError };
}

describe("usePolling", () => {
  it("polls while active, then stops", async () => {
    fetchMock.mockImplementation(async () => Response.json({ n: 1 }));
    const { onData, rerender } = poll();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(onData).toHaveBeenCalledTimes(2);
    expect(onData).toHaveBeenCalledWith({ n: 1 });
    rerender({ active: false });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, 1],
    [404, 1],
    [500, 3],
  ])("after a %i it makes %i requests in 9 seconds", async (status, calls) => {
    fetchMock.mockImplementation(async () => new Response("", { status }));
    const { onError } = poll();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    expect(onError).toHaveBeenCalledTimes(calls);
  });
});
