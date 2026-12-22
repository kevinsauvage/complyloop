"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const FIRST_DELAY_MS = 5_000;
const MAX_DELAY_MS = 30_000;
const GIVE_UP_AFTER_MS = 10 * 60_000;

// Shared so several queued reviews on one page refresh it once, not once each.
let lastRefreshAt = 0;

export function ReviewQueuedRefresh() {
  const router = useRouter();
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    if (gaveUp) return;
    const startedAt = Date.now();
    let delay = FIRST_DELAY_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = () => {
      if (Date.now() - lastRefreshAt < FIRST_DELAY_MS) return;
      lastRefreshAt = Date.now();
      router.refresh();
    };
    const tick = () => {
      if (Date.now() - startedAt >= GIVE_UP_AFTER_MS) {
        setGaveUp(true);
        return;
      }
      if (!document.hidden) refresh();
      delay = Math.min(delay * 2, MAX_DELAY_MS);
      timer = setTimeout(tick, delay);
    };
    const onVisibilityChange = () => {
      if (!document.hidden && Date.now() - startedAt < GIVE_UP_AFTER_MS) {
        refresh();
      }
    };

    timer = setTimeout(tick, delay);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [gaveUp, router]);

  return gaveUp ? (
    <p className="text-sm text-muted-foreground" role="status">
      Still drafting after 10 minutes. Reload the page to check again.
    </p>
  ) : null;
}
