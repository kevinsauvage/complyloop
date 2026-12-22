import type { Page } from "playwright-core";

import { type CapturedHit } from "./hit-capture.ts";
import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { PartialResult } from "./types.ts";

interface MediaState {
  el: HTMLMediaElement;
  paused: boolean;
  muted: boolean;
}
type MediaWindow = Window & {
  __complyloopMedia?: HTMLMediaElement[];
  __complyloopMediaState?: MediaState;
};

const MAX_MEDIA = 20;

export async function mediaKeyboardViolation(
  page: Page,
): Promise<PartialResult> {
  const count = await page.evaluate(() => {
    const media = Array.from(
      document.querySelectorAll<HTMLMediaElement>(
        "video[controls], audio[controls]",
      ),
    ).filter(
      (el) =>
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== "hidden",
    );
    (window as MediaWindow).__complyloopMedia = media;
    return media.length;
  });

  const unfocusable: CapturedHit[] = [];
  const unresponsive: CapturedHit[] = [];
  let untested = count > MAX_MEDIA;
  for (let index = 0; index < Math.min(count, MAX_MEDIA); index++) {
    const start = await pageEvaluateWithHitCapture(
      page,
      (captureHit, at) => {
        const media = (window as MediaWindow).__complyloopMedia?.[at];
        if (!media?.isConnected) return null;
        media.focus();
        (window as MediaWindow).__complyloopMediaState = {
          el: media,
          paused: media.paused,
          muted: media.muted,
        };
        media.muted = true;
        return {
          hit: captureHit(media),
          focused:
            document.activeElement === media &&
            !media.getAttribute("tabindex")?.trim().startsWith("-"),
        };
      },
      index,
    );
    if (!start) {
      untested = true;
      continue;
    }

    // A real key press: browsers ignore synthetic key events on native controls.
    if (start.focused) await page.keyboard.press("Space");

    const { operated, loaded } = await page.evaluate(() => {
      const probe = (window as MediaWindow).__complyloopMediaState;
      if (!probe) return { operated: false, loaded: false };
      const changed = probe.el.paused !== probe.paused;
      if (changed && probe.paused) probe.el.pause();
      else if (changed) void probe.el.play().catch(() => undefined);
      probe.el.muted = probe.muted;
      return { operated: changed, loaded: probe.el.readyState >= 1 };
    });
    if (!start.focused) unfocusable.push(start.hit);
    // Without data the browser disables the controls, which is not the page's fault.
    else if (!operated && !loaded) untested = true;
    else if (!operated) unresponsive.push(start.hit);
  }

  const hits = [...unfocusable, ...unresponsive];
  if (hits.length === 0) return { violation: null, untested };
  return {
    untested,
    violation: {
      id: "media-keyboard",
      impact: "serious",
      description:
        unfocusable.length > 0
          ? "Native media controls are not keyboard-focusable."
          : "Native media controls did not respond to the Space key.",
      help: "Ensure <video controls> and <audio controls> can be focused and operated with the keyboard (WCAG 2.1.1 / RGAA 4.11).",
      nodes: toViolationNodes(hits),
    },
  };
}
