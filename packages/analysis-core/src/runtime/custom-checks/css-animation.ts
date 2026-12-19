import type { Page } from "playwright-core";

import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

/**
 * RGAA 13.8.1 (CSS part): a CSS animation that starts on load and never ends
 * or lasts over 5 s. Must run before axe, which shortens every animation.
 * Whether a pause control exists is for a person to decide.
 */
export async function cssAnimationViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const found: ReturnType<typeof captureHit>[] = [];
    const seen = new Set<Element>();
    for (const animation of document.getAnimations()) {
      if (!("animationName" in animation)) continue;
      if (animation.playState !== "running") continue;
      const effect = animation.effect;
      const target = effect instanceof KeyframeEffect ? effect.target : null;
      if (!(target instanceof Element) || seen.has(target)) continue;
      const timing = effect!.getComputedTiming();
      if (Number(timing.activeDuration) <= 5000) continue;
      const rect = target.getBoundingClientRect();
      const style = getComputedStyle(target);
      if (
        rect.width === 0 ||
        rect.height === 0 ||
        style.visibility === "hidden" ||
        style.opacity === "0"
      ) {
        continue;
      }
      seen.add(target);
      if (found.length < 5) found.push(captureHit(target));
    }
    return found;
  });
  if (hits.length === 0) return null;
  return {
    id: "css-animation",
    impact: "moderate",
    description:
      "A CSS animation starts on its own and runs for more than 5 seconds or forever.",
    help: "Moving content that lasts over 5 s needs a way to pause or stop it (RGAA 13.8.1).",
    nodes: toViolationNodes(hits),
  };
}
