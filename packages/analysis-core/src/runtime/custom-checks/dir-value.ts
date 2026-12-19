import type { Page } from "playwright-core";

import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

/** RGAA 8.10.2: a dir attribute holds `ltr` or `rtl`. `auto` is valid HTML, so it is only flagged. */
export async function dirValueViolations(
  page: Page,
): Promise<CustomViolation[]> {
  const { invalid, auto } = await pageEvaluateWithHitCapture(
    page,
    (captureHit) => {
      const invalidHits = [];
      const autoHits = [];
      for (const el of document.querySelectorAll("[dir]")) {
        const value = el.getAttribute("dir") ?? "";
        if (value === "ltr" || value === "rtl") continue;
        if (value === "auto") {
          if (autoHits.length < 5) autoHits.push(captureHit(el));
        } else if (invalidHits.length < 5) {
          invalidHits.push(captureHit(el));
        }
      }
      return { invalid: invalidHits, auto: autoHits };
    },
  );

  const violations: CustomViolation[] = [];
  if (invalid.length > 0) {
    violations.push({
      id: "dir-value",
      impact: "moderate",
      description: 'A dir attribute holds a value other than "ltr" or "rtl".',
      help: 'Set dir to "ltr" or "rtl" (RGAA 8.10.2).',
      nodes: toViolationNodes(invalid),
    });
  }
  if (auto.length > 0) {
    violations.push({
      id: "dir-value",
      impact: "minor",
      advisory: true,
      description:
        'dir="auto" lets the browser guess the direction; RGAA 8.10.2 expects "ltr" or "rtl".',
      help: "Check that the text direction is what the content needs (RGAA 8.10.2).",
      nodes: toViolationNodes(auto),
    });
  }
  return violations;
}
