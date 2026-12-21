"use client";

import { useSyncExternalStore } from "react";

import { formatDateTimeWithZone } from "@/core/datetime";
import { cn } from "@/lib/utils";

const subscribe = () => () => {};

/**
 * Server and hydration passes print UTC, then the browser re-renders in the viewer's zone,
 * so every stamp agrees; the printed offset keeps the instant unambiguous.
 */
export function FormattedDateTime({
  iso,
  className,
}: {
  iso: string;
  className?: string;
}) {
  const label = useSyncExternalStore(
    subscribe,
    () => formatDateTimeWithZone(iso),
    () => formatDateTimeWithZone(iso, "UTC"),
  );
  return (
    <time dateTime={iso} className={cn(className)}>
      {label}
    </time>
  );
}
