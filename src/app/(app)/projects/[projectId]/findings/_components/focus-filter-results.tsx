"use client";

import { useEffect } from "react";

/** After a filter navigation, focus moves to the results heading instead of <body>. */
export function FocusFilterResults({ targetId }: { targetId: string }) {
  useEffect(() => {
    let flagged = false;
    try {
      flagged = sessionStorage.getItem("complyloop-focus-results") === "1";
      sessionStorage.removeItem("complyloop-focus-results");
    } catch {}
    if (!flagged) return;
    const target = document.getElementById(targetId);
    if (target instanceof HTMLElement) target.focus();
  }, [targetId]);

  return null;
}
