import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReviewFinishedToast, ReviewProgress } from "./review-progress";

const refresh = vi.hoisted(() => vi.fn());

const announceResult = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/use-action-toast", () => ({ announceResult }));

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
  announceResult.mockReset();
  vi.useRealTimers();
});

function progress(code = "RGAA 8.6") {
  return (
    <ReviewProgress
      code={code}
      createdAt={new Date(clock).toISOString()}
      restart={<button type="button">Restart the draft</button>}
    />
  );
}

describe("ReviewProgress", () => {
  it("shows the elapsed time and refreshes every 5 seconds", () => {
    render(progress());
    act(() => vi.advanceTimersByTime(1_000));
    const first = refresh.mock.calls.length;
    act(() => vi.advanceTimersByTime(64_000));
    expect(screen.getByText("1:05")).toBeInTheDocument();
    expect(refresh.mock.calls.length - first).toBe(12);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("does not refresh a hidden tab", () => {
    setHidden(true);
    render(progress());
    act(() => vi.advanceTimersByTime(60_000));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes the page once when several reviews are queued", () => {
    render(
      <>
        {progress("RGAA 8.6")}
        {progress("RGAA 11.2")}
      </>,
    );
    act(() => vi.advanceTimersByTime(4_000));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("offers a restart after 10 minutes and refreshes less often", () => {
    render(progress());
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(screen.getByText(/longer than expected/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Restart the draft" }),
    ).toBeInTheDocument();
    refresh.mockReset();
    act(() => vi.advanceTimersByTime(60_000));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

describe("ReviewFinishedToast", () => {
  it("announces a queued review that finishes, and nothing on load", () => {
    const { rerender } = render(
      <ReviewFinishedToast code="RGAA 8.6" status="ready" />,
    );
    expect(announceResult).not.toHaveBeenCalled();
    rerender(<ReviewFinishedToast code="RGAA 8.6" status="queued" />);
    rerender(<ReviewFinishedToast code="RGAA 8.6" status="ready" />);
    expect(announceResult).toHaveBeenCalledExactlyOnceWith(
      true,
      "The AI draft for RGAA 8.6 is ready.",
    );
  });

  it("announces a failure as an error", () => {
    const { rerender } = render(
      <ReviewFinishedToast code="RGAA 8.6" status="queued" />,
    );
    rerender(<ReviewFinishedToast code="RGAA 8.6" status="failed" />);
    expect(announceResult).toHaveBeenCalledWith(
      false,
      "The AI review of RGAA 8.6 did not complete.",
    );
  });
});
