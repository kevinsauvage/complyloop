"use client";

import { useEffect, useEffectEvent } from "react";

const POLL_MS = 3_000;

/**
 * Fetches `url` every 3 seconds while `active`, one request at a time and never in a hidden tab.
 * Stops on 401, 403 and 404: signed out or deleted, asking again cannot help.
 */
export function usePolling(
  active: boolean,
  options: {
    url: () => string;
    onData: (body: unknown) => void;
    onError: () => void;
  },
): void {
  const url = useEffectEvent(options.url);
  const onData = useEffectEvent(options.onData);
  const onError = useEffectEvent(options.onError);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let inFlight = false;

    function stop(): void {
      stopped = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", poll);
    }

    async function poll(): Promise<void> {
      if (stopped || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const response = await fetch(url());
        if (stopped) return;
        if ([401, 403, 404].includes(response.status)) stop();
        if (!response.ok) throw new Error(String(response.status));
        const body: unknown = await response.json();
        if (!stopped) onData(body);
      } catch {
        onError();
      } finally {
        inFlight = false;
      }
    }

    const interval = window.setInterval(poll, POLL_MS);
    document.addEventListener("visibilitychange", poll);
    return stop;
  }, [active]);
}
