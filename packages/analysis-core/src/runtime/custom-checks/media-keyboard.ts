import type { Page } from "playwright-core";

import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

type MediaWindow = Window & {
  __complyloopMedia?: { el: HTMLMediaElement; paused: boolean; muted: boolean };
};

export async function mediaKeyboardViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const start = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const media = document.querySelector("video[controls], audio[controls]");
    if (!(media instanceof HTMLMediaElement) || media.readyState < 1) {
      return null;
    }
    media.focus();
    (window as MediaWindow).__complyloopMedia = {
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
  });
  if (!start) return null;

  // A real key press: browsers ignore synthetic key events on native controls.
  if (start.focused) await page.keyboard.press("Space");

  const operated = await page.evaluate(() => {
    const probe = (window as MediaWindow).__complyloopMedia;
    if (!probe) return true;
    const changed = probe.el.paused !== probe.paused;
    if (changed && probe.paused) probe.el.pause();
    else if (changed) void probe.el.play().catch(() => undefined);
    probe.el.muted = probe.muted;
    return changed;
  });
  if (start.focused && operated) return null;

  return {
    id: "media-keyboard",
    impact: "serious",
    description: start.focused
      ? "Native media controls did not respond to the Space key."
      : "Native media controls are not keyboard-focusable.",
    help: "Ensure <video controls> and <audio controls> can be focused and operated with the keyboard (WCAG 2.1.1 / RGAA 4.11).",
    nodes: toViolationNodes([start.hit]),
  };
}
