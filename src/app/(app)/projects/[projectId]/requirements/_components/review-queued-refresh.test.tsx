import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReviewQueuedRefresh } from "./review-queued-refresh";

const refresh = vi.hoisted(() => vi.fn());

const router = vi.hoisted(() => ({ refresh }));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
}

let clock = Date.parse("2026-12-21T12:00:00Z");

beforeEach(() => {
  vi.useFakeTimers();
  // Fresh hour per test: the component shares its last-refresh time across instances.
  clock += 60 * 60_000;
  vi.setSystemTime(clock);
  setHidden(false);
});

afterEach(() => {
  cleanup();
  refresh.mockReset();
  vi.useRealTimers();
});

describe("ReviewQueuedRefresh", () => {
  it("refreshes after 5 s, then backs off", () => {
    render(<ReviewQueuedRefresh />);
    act(() => vi.advanceTimersByTime(5_000));
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(9_999));
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("does not refresh a hidden tab", () => {
    setHidden(true);
    render(<ReviewQueuedRefresh />);
    act(() => vi.advanceTimersByTime(60_000));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes the page once when several reviews are queued", () => {
    render(
      <>
        <ReviewQueuedRefresh />
        <ReviewQueuedRefresh />
      </>,
    );
    act(() => vi.advanceTimersByTime(5_000));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stops after 10 minutes and says so", () => {
    render(<ReviewQueuedRefresh />);
    act(() => vi.advanceTimersByTime(10 * 60_000 + 30_000));
    const calls = refresh.mock.calls.length;
    expect(screen.getByText(/Still drafting after 10 minutes/)).toBeTruthy();
    act(() => vi.advanceTimersByTime(30 * 60_000));
    expect(refresh).toHaveBeenCalledTimes(calls);
  });
});
