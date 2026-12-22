import type { Page } from "playwright-core";

import { BROWSER_KEYBOARD_HELPERS, type CapturedHit } from "./hit-capture.ts";
import type { CustomViolation, CustomViolationNode } from "./types.ts";

/** Reachability in the tab order only; arrow-key operability is not simulated. */

type WidgetHit = CapturedHit & {
  elementLabel: string;
  failureSummary: string;
};

type WidgetHelpers = {
  captureHit: (el: Element) => CapturedHit;
  isKeyboardFocusable: (el: Element) => boolean;
};

function toNodes(hits: WidgetHit[]): CustomViolationNode[] {
  return hits.map((hit) => ({
    html: hit.html,
    target: [hit.selector],
    elementLabel: hit.elementLabel,
    failureSummary: hit.failureSummary,
  }));
}

export async function widgetKeyboardViolations(
  page: Page,
): Promise<CustomViolation[]> {
  const violations: CustomViolation[] = [];

  const tabNodes = toNodes(
    await collectWidgetHits(
      page,
      '[role="tablist"]',
      tablistIsViolation.toString(),
      "tablist",
      "None of the tabs participate in the tab order, so the widget cannot be reached or operated with a keyboard.",
    ),
  );
  if (tabNodes.length > 0) {
    violations.push({
      id: "tabs-keyboard",
      impact: "serious",
      description: "A tablist has no tab in the keyboard tab order.",
      help: "At least one tab must be in the keyboard tab order so the widget is reachable (RGAA 7.3 / WCAG 2.1.1). Arrow-key navigation inside the tablist is not verified by this check.",
      nodes: tabNodes,
    });
  }

  const disclosureNodes = toNodes(
    await collectWidgetHits(
      page,
      "[aria-expanded]",
      disclosureIsViolation.toString(),
      "aria-expanded toggle",
      "The element manages an expanded/contracted relationship but is not focusable and has no button/combobox/link role, so a keyboard user cannot toggle it.",
    ),
  );
  if (disclosureNodes.length > 0) {
    violations.push({
      id: "disclosure-keyboard",
      impact: "serious",
      description: "An aria-expanded toggle is not keyboard-activatable.",
      help: "A control that expands/collapses content must itself be focusable and operable from the keyboard (RGAA 7.3 / WCAG 2.1.1).",
      nodes: disclosureNodes,
    });
  }

  const menuNodes = toNodes(
    await collectWidgetHits(
      page,
      '[role="menu"], [role="menubar"]',
      menuIsViolation.toString(),
      "menu",
      "No item of this menu can take keyboard focus, so a keyboard user cannot reach any of them.",
    ),
  );
  if (menuNodes.length > 0) {
    violations.push({
      id: "menu-keyboard",
      impact: "serious",
      description: "A menu has no item that can take keyboard focus.",
      help: "Menu items must be able to take focus so a keyboard user can navigate the menu (RGAA 7.3 / WCAG 2.1.1). Arrow-key navigation inside the menu is not verified by this check.",
      nodes: menuNodes,
    });
  }

  return violations;
}

function tablistIsViolation(
  el: Element,
  { isKeyboardFocusable }: WidgetHelpers,
): boolean {
  const tabs = Array.from(el.querySelectorAll(':scope [role="tab"]'));
  if (tabs.length === 0) return false;
  return tabs.every((tab) => !isKeyboardFocusable(tab));
}

function disclosureIsViolation(
  el: Element,
  { isKeyboardFocusable }: WidgetHelpers,
): boolean {
  if (isKeyboardFocusable(el)) return false;
  return Boolean(el.getAttribute("aria-controls"));
}

/** A closed or arrow-key menu may hold every item at `tabindex="-1"`: script moves focus there. */
function menuIsViolation(
  el: Element,
  { isKeyboardFocusable }: WidgetHelpers,
): boolean {
  if (el.closest('[aria-hidden="true"]')) return false;
  if (el.hasAttribute("aria-activedescendant")) return false;
  const items = Array.from(el.querySelectorAll('[role^="menuitem"]'));
  if (items.length === 0) return false;
  return items.every(
    (item) => !item.hasAttribute("tabindex") && !isKeyboardFocusable(item),
  );
}

async function collectWidgetHits(
  page: Page,
  selector: string,
  isViolationSrc: string,
  elementLabel: string,
  failureSummary: string,
): Promise<WidgetHit[]> {
  return page.evaluate(
    ({ helperSrc, selector, isViolationSrc, elementLabel, failureSummary }) => {
      const helpers = new Function(`return (${helperSrc})`)() as WidgetHelpers;
      const isViolation = new Function(`return (${isViolationSrc})`)() as (
        el: Element,
        helpers: WidgetHelpers,
      ) => boolean;

      const found: WidgetHit[] = [];
      const seen = new Set<string>();

      document.querySelectorAll(selector).forEach((el) => {
        // A toggle hidden at this viewport reaches no one, so it cannot trap anyone.
        if (el.getClientRects().length === 0) return;
        if (el.closest("[inert]")) return;
        if (!isViolation(el, helpers)) return;

        const hit = helpers.captureHit(el);
        if (seen.has(hit.selector)) return;
        seen.add(hit.selector);
        found.push({
          ...hit,
          elementLabel,
          failureSummary,
        });
      });

      return found;
    },
    {
      helperSrc: BROWSER_KEYBOARD_HELPERS,
      selector,
      isViolationSrc,
      elementLabel,
      failureSummary,
    },
  );
}
