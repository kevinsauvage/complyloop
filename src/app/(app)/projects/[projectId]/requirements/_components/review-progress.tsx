"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";

import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";

import { announceResult } from "@/hooks/use-action-toast";

const REFRESH_MS = 5_000;
const SLOW_REFRESH_MS = 30_000;
const SLOW_AFTER_MS = 10 * 60_000;

// Shared so several queued reviews on one page refresh it once, not once each.
let lastRefreshAt = 0;

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function ReviewProgress({
  code,
  createdAt,
  restart,
}: {
  code: string;
  createdAt: string;
  restart: ReactNode;
}) {
  const router = useRouter();
  const [elapsed, setElapsed] = useState<number | null>(null);

  useEffect(() => {
    const startedAt = Date.parse(createdAt);
    const timer = setInterval(() => {
      const now = Date.now();
      setElapsed(now - startedAt);
      const every =
        now - startedAt >= SLOW_AFTER_MS ? SLOW_REFRESH_MS : REFRESH_MS;
      if (document.hidden || now - lastRefreshAt < every) return;
      lastRefreshAt = now;
      router.refresh();
    }, 1_000);
    return () => clearInterval(timer);
  }, [createdAt, router]);

  const slow = elapsed !== null && elapsed >= SLOW_AFTER_MS;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-signal/30 bg-signal/5 p-3 text-sm">
      <div className="flex items-start gap-2.5">
        <LoaderCircle
          aria-hidden
          className="mt-0.5 size-4 shrink-0 animate-spin text-signal motion-reduce:animate-none"
        />
        <div role="status">
          <p className="font-medium text-foreground">
            AI review of {code} in progress
          </p>
          <p className="text-muted-foreground">
            {slow
              ? "This is taking longer than expected. You can keep waiting or restart it."
              : "Reading your live pages, then asking the model. This usually takes about a minute, and the draft appears here by itself."}
          </p>
        </div>
        {elapsed !== null ? (
          <span
            aria-hidden
            className="ml-auto font-mono text-xs text-muted-foreground tabular-nums"
          >
            {formatElapsed(elapsed)}
          </span>
        ) : null}
      </div>
      {slow ? restart : null}
    </div>
  );
}

/** Stays mounted across statuses, so it sees a queued review finish. */
export function ReviewFinishedToast({
  code,
  status,
}: {
  code: string;
  status: RequirementAiReview["status"] | undefined;
}) {
  const previous = useRef(status);

  useEffect(() => {
    const wasQueued = previous.current === "queued";
    previous.current = status;
    if (!wasQueued) return;
    if (status === "ready") {
      announceResult(true, `The AI draft for ${code} is ready.`);
    } else if (status === "failed") {
      announceResult(false, `The AI review of ${code} did not complete.`);
    }
  }, [code, status]);

  return null;
}
