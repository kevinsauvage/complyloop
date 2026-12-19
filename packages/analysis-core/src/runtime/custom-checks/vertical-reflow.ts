import type { Page } from "playwright-core";

import { pageEvaluateWithHitCapture } from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";
import { selectorOf } from "./widget-keyboard-utils.ts";

const VERTICAL_TEXT_VIEWPORT = { width: 1024, height: 256 } as const;

/** True when some text on the page is set in a vertical writing mode. */
export function hasVerticalText(): boolean {
  const elements = document.body.querySelectorAll("*");
  const limit = Math.min(elements.length, 5000);
  for (let index = 0; index < limit; index += 1) {
    const el = elements[index]!;
    const hasText = Array.from(el.childNodes).some(
      (node) => node.nodeType === 3 && (node.textContent ?? "").trim() !== "",
    );
    if (!hasText) continue;
    const mode = getComputedStyle(el).writingMode;
    if (mode.startsWith("vertical") || mode.startsWith("sideways")) return true;
  }
  return false;
}

export const HAS_VERTICAL_TEXT_SRC = hasVerticalText.toString();

/**
 * RGAA 10.11.2: content read vertically must stay usable at 256 CSS pixels of
 * height without scrolling in both directions. Flag only: with vertical text
 * present, the page is measured at that height and a person judges the result.
 */
export async function verticalReflowViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const original = page.viewportSize();
  try {
    if (!(await page.evaluate(hasVerticalText))) return null;
    await page.setViewportSize(VERTICAL_TEXT_VIEWPORT);
    const hit = await pageEvaluateWithHitCapture(page, (captureHit) => {
      const root = document.documentElement;
      return root.scrollHeight > root.clientHeight + 1
        ? captureHit(root)
        : null;
    });
    if (!hit) return null;
    return {
      id: "vertical-reflow",
      impact: "moderate",
      advisory: true,
      description:
        "Content with a vertical reading direction needs vertical scrolling at 256 CSS pixels of height.",
      help: "Check that vertical-text content reflows at 256 px height without two-dimensional scrolling (RGAA 10.11.2).",
      nodes: [{ html: hit.html, target: [selectorOf(hit)] }],
    };
  } finally {
    if (original) await page.setViewportSize(original);
  }
}
