import type { Page } from "playwright-core";

import type { CustomViolation, CustomViolationNode } from "./types.ts";

function node(
  sel: string,
  html: string,
  failureSummary: string,
): CustomViolationNode {
  return { html, target: [sel], elementLabel: sel, failureSummary };
}

export async function dialogFocusViolations(
  page: Page,
): Promise<CustomViolation[]> {
  const violations: CustomViolation[] = [];

  const findDialogs = await page.evaluate(() => {
    const sels: string[] = [];
    document
      .querySelectorAll('[role="dialog"], [role="alertdialog"], dialog')
      .forEach((el) => {
        const e = el as HTMLElement;
        const open =
          e.tagName === "DIALOG"
            ? (e as unknown as { open: boolean }).open
            : !e.hidden &&
              e.getAttribute("aria-hidden") !== "true" &&
              e.getClientRects().length > 0 &&
              getComputedStyle(e).visibility !== "hidden";
        if (open) {
          const sel = e.id
            ? `#${e.id}`
            : `${e.tagName.toLowerCase()}[role="${e.getAttribute("role") ?? "dialog"}"]`;
          if (!sels.includes(sel)) sels.push(sel);
        }
      });
    return sels;
  });

  if (findDialogs.length === 0) return [];

  for (const sel of findDialogs) {
    await page.evaluate((s) => {
      const d = document.querySelector(s) as HTMLElement | null;
      const trigger = d?.getAttribute("data-trigger");
      if (trigger) {
        const t = document.querySelector(trigger) as HTMLElement | null;
        t?.focus();
      }
    }, sel);

    const inDialog = await page.evaluate((s) => {
      const d = document.querySelector(s);
      const a = document.activeElement;
      if (!d || !a) return false;
      return d.contains(a);
    }, sel);
    if (!inDialog) {
      violations.push({
        id: "dialog-keyboard",
        impact: "serious",
        description: "Opening the dialog did not move keyboard focus into it.",
        help: "When a dialog opens, focus must move into it so keyboard and screen-reader users can operate it (WCAG 2.4.3 / RGAA 7.3).",
        nodes: [
          node(
            sel,
            `<${sel.slice(1)} role="dialog">`,
            "Focus is not moved into the dialog on open.",
          ),
        ],
      });
    }

    const isModal = await page.evaluate((s) => {
      const d = document.querySelector(s);
      return d?.getAttribute("aria-modal") === "true";
    }, sel);
    if (isModal) {
      if (!inDialog) {
        await page.evaluate((s) => {
          const d = document.querySelector(s);
          const first = d?.querySelector(
            "input, button, a[href], [tabindex]:not([tabindex='-1'])",
          ) as HTMLElement | null;
          first?.focus();
        }, sel);
      }
      let leaked = false;
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Tab");
        leaked = await page.evaluate((s) => {
          const d = document.querySelector(s);
          const a = document.activeElement;
          return !!(d && a && a !== document.body && !d.contains(a));
        }, sel);
        if (leaked) break;
      }
      if (leaked) {
        violations.push({
          id: "keyboard-trap",
          impact: "critical",
          description: "Tab focus leaks out of an open modal dialog.",
          help: "A modal dialog must keep keyboard focus inside it while open (WCAG 2.1.2 / RGAA 12.9).",
          nodes: [
            node(
              sel,
              `<${sel.slice(1)} role="dialog" aria-modal="true">`,
              "Tab carried focus outside the modal while it is still open.",
            ),
          ],
        });
      }
    }

    const triggerSel = await page.evaluate((s) => {
      const d = document.querySelector(s);
      return d?.getAttribute("data-trigger") ?? null;
    }, sel);
    if (triggerSel) {
      await page.keyboard.press("Escape");
      const restored = await page.evaluate((t) => {
        const tr = document.querySelector(t);
        const a = document.activeElement;
        return !!(tr && a && (tr.contains(a) || tr === a));
      }, triggerSel);
      if (!restored) {
        violations.push({
          id: "dialog-keyboard",
          impact: "serious",
          description:
            "Closing the dialog did not return focus to the trigger.",
          help: "When a dialog closes, focus must return to the element that opened it (WCAG 2.4.3 / RGAA 7.3).",
          nodes: [
            node(
              triggerSel,
              `<${triggerSel.slice(1)}>`,
              "Focus was not returned to the dialog's trigger after close.",
            ),
          ],
        });
      }
    }
  }

  return violations;
}
