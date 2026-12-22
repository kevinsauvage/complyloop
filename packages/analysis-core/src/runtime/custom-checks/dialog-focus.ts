import type { Page } from "playwright-core";

import { pageEvaluateWithHitCapture } from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

type DialogWindow = Window & { __complyloopDialogs?: Element[] };

const MAX_TAB_PRESSES = 6;

/**
 * Open custom modals only. The browser itself keeps focus inside a native `showModal()` dialog, and
 * a non-modal one (a cookie banner) must not take focus. Whether focus moved in on open is not
 * observable here: the page is blurred before every probe.
 */
export async function dialogFocusViolations(
  page: Page,
): Promise<CustomViolation[]> {
  const count = await page.evaluate(() => {
    const open = Array.from(
      document.querySelectorAll('[aria-modal="true"]'),
    ).filter(
      (el) =>
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== "hidden" &&
        !el.closest('[aria-hidden="true"]') &&
        !el.matches(":modal"),
    );
    (window as DialogWindow).__complyloopDialogs = open;
    return open.length;
  });

  const violations: CustomViolation[] = [];
  for (let index = 0; index < count; index++) {
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    let entered = false;
    let escaped = false;
    for (let press = 0; press < MAX_TAB_PRESSES && !escaped; press++) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate((at) => {
        const dialog = (window as DialogWindow).__complyloopDialogs?.[at];
        const active = document.activeElement;
        if (!dialog?.isConnected || !active || active === document.body) {
          return "nowhere";
        }
        return dialog.contains(active) ? "inside" : "outside";
      }, index);
      if (where === "inside") entered = true;
      escaped = where === "outside";
    }
    if (entered && !escaped) continue;

    const hit = await pageEvaluateWithHitCapture(
      page,
      (captureHit, at) => {
        const dialog = (window as DialogWindow).__complyloopDialogs?.[at];
        return dialog ? captureHit(dialog) : null;
      },
      index,
    );
    if (!hit) continue;
    const node = {
      html: hit.html,
      target: [hit.selector],
      elementLabel: hit.elementLabel,
    };
    violations.push(
      !escaped
        ? {
            id: "dialog-keyboard",
            impact: "serious",
            advisory: true,
            description:
              "A modal dialog is open but Tab reaches nothing, in it or behind it.",
            help: "Check that keyboard users can read and close this dialog (WCAG 2.4.3 / RGAA 7.1).",
            nodes: [node],
          }
        : entered
          ? {
              id: "keyboard-trap",
              impact: "critical",
              description: "Tab focus leaks out of an open modal dialog.",
              help: "A modal dialog must keep keyboard focus inside it while open (WCAG 2.4.3 / RGAA 7.1).",
              nodes: [
                {
                  ...node,
                  failureSummary:
                    "Tab carried focus outside the modal while it is still open.",
                },
              ],
            }
          : {
              id: "dialog-keyboard",
              impact: "serious",
              description:
                "A modal dialog is open but Tab reaches the page behind it first.",
              help: "While a modal dialog is open, keyboard focus must be in it so keyboard and screen-reader users can operate it (WCAG 2.4.3 / RGAA 7.1).",
              nodes: [
                {
                  ...node,
                  failureSummary: "Tab went to the page behind the open modal.",
                },
              ],
            },
    );
  }
  return violations;
}
