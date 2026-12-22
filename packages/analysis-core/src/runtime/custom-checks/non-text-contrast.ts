import type { Locator, Page } from "playwright-core";

import { parseCssColor } from "../css-color.ts";
import { type CapturedHit } from "./hit-capture.ts";
import {
  locatorEvaluateWithHitCapture,
  pageEvaluateWithHitCapture,
} from "./hit-capture-evaluate.ts";
import { NON_TEXT_CONTRAST_CONTROL_SELECTOR } from "./interactive-control-selectors.ts";
import type { CustomViolationNode, PartialResult } from "./types.ts";

export function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(
  a: [number, number, number],
  b: [number, number, number],
): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * WCAG 1.4.11 asks for a 3:1 boundary only when the boundary identifies the control.
 * Stringified into the page: keep self-contained.
 */
export function contentIdentifiesControl(
  el: Element,
  background: [number, number, number],
  parseColor: (value: string) => { rgb: [number, number, number] } | null,
  contrast: (
    a: [number, number, number],
    b: [number, number, number],
  ) => number,
): boolean {
  let hasContent = false;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node.textContent ?? "").trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    // Visually-hidden (sr-only) text is 1px: it does not identify anything.
    if (rect.width > 2 && rect.height > 2) {
      hasContent = true;
      break;
    }
  }
  if (!hasContent) {
    for (const graphic of Array.from(el.querySelectorAll("svg,img"))) {
      const rect = graphic.getBoundingClientRect();
      if (rect.width >= 8 && rect.height >= 8) {
        hasContent = true;
        break;
      }
    }
  }
  if (!hasContent) return false;
  const color = parseColor(getComputedStyle(el).color);
  return color !== null && contrast(color.rgb, background) >= 3;
}

type Rgb = [number, number, number];

/**
 * Translucent layers are composited up to the first opaque one: a 30% tint is not solid.
 * Stringified into the page: keep self-contained.
 */
export function backgroundRgb(
  el: Element,
  parseColor: typeof parseCssColor,
): Rgb {
  const layers: Array<{ rgb: Rgb; alpha: number }> = [];
  let current: Element | null = el;
  while (current) {
    const parsed = parseColor(getComputedStyle(current).backgroundColor);
    if (parsed && parsed.alpha > 0) {
      layers.push(parsed);
      if (parsed.alpha >= 1) break;
    }
    current = current.parentElement;
  }
  // Nothing opaque behind the layers: the canvas default is white.
  let color: Rgb = [255, 255, 255];
  for (const { rgb, alpha } of layers.reverse()) {
    color = [
      rgb[0] * alpha + color[0] * (1 - alpha),
      rgb[1] * alpha + color[1] * (1 - alpha),
      rgb[2] * alpha + color[2] * (1 - alpha),
    ];
  }
  return color;
}

/**
 * The best contrast that outlines the control when it is below 3:1, else null. An edge shows where
 * the border meets the fill or the page, or where the fill meets the page.
 * Stringified into the page: keep self-contained.
 */
export function weakBoundaryRatio(
  el: Element,
  parseColor: typeof parseCssColor,
  contrast: typeof contrastRatio,
  backgroundOf: typeof backgroundRgb,
  identifiedByContent: typeof contentIdentifiesControl,
): number | null {
  const style = getComputedStyle(el);
  if (parseFloat(style.borderTopWidth) <= 0) return null;
  const parsed = parseColor(style.borderTopColor);
  // Transparent borders are placeholders; unparsable ones are skipped, not measured as garbage.
  if (!parsed || parsed.alpha === 0) return null;
  const fill = backgroundOf(el, parseColor);
  if (identifiedByContent(el, fill, parseColor, contrast)) return null;
  const around = el.parentElement
    ? backgroundOf(el.parentElement, parseColor)
    : fill;
  const { rgb, alpha } = parsed;
  const border: Rgb = [
    rgb[0] * alpha + fill[0] * (1 - alpha),
    rgb[1] * alpha + fill[1] * (1 - alpha),
    rgb[2] * alpha + fill[2] * (1 - alpha),
  ];
  const ratio = Math.max(
    contrast(border, fill),
    contrast(border, around),
    contrast(fill, around),
  );
  return ratio >= 3 ? null : ratio;
}

/** Evaluates in the page to `(el) => number | null`. */
export const WEAK_BOUNDARY_SRC = `(function weakBoundarySource() {
  const parseCssColor = (${parseCssColor.toString()});
  const relativeLuminance = (${relativeLuminance.toString()});
  const contrastRatio = (${contrastRatio.toString()});
  const contentIdentifiesControl = (${contentIdentifiesControl.toString()});
  const backgroundRgb = (${backgroundRgb.toString()});
  const weakBoundaryRatio = (${weakBoundaryRatio.toString()});
  return (el) => weakBoundaryRatio(el, parseCssColor, contrastRatio, backgroundRgb, contentIdentifiesControl);
})()`;

const HOVER_BUDGET_MS = 20_000;
const HOVER_TRIES = 3;
const MAX_NODES = 5;

interface ContrastHit extends CapturedHit {
  state: "default" | "hover" | "selected";
  ratio: number;
}

export async function nonTextContrastViolation(
  page: Page,
): Promise<PartialResult> {
  const {
    violations: initial,
    controlCount,
    borderSample,
  } = await collectCurrentHits(page);
  // Border colors serialize differently per Chromium build; this sample shows which.
  console.info(
    `[diag] non-text-contrast controls=${controlCount} borderSample=${borderSample}`,
  );
  const hits: ContrastHit[] = [...initial];

  const locators = page.locator(NON_TEXT_CONTRAST_CONTROL_SELECTOR);
  const lookalikes = await groupLookalikes(locators);
  const deadline = Date.now() + HOVER_BUDGET_MS;
  let untested = false;
  for (const indexes of lookalikes) {
    if (hits.length >= MAX_NODES) break;
    if (Date.now() > deadline) {
      untested = true;
      break;
    }
    const hovered = await hoverFirstReachable(locators, indexes);
    if (!hovered) {
      untested = true;
      continue;
    }
    const hoverHit = await collectHoverHit(hovered);
    await page.mouse.move(0, 0);
    if (hoverHit) hits.push(hoverHit);
  }

  if (hits.length === 0) return { violation: null, untested };

  const nodes: CustomViolationNode[] = hits.slice(0, MAX_NODES).map((hit) => ({
    html: hit.html,
    target: [hit.selector],
    failureSummary: `${hit.state} chrome contrast is ${hit.ratio.toFixed(2)}:1 (needs 3:1).`,
  }));

  return {
    untested,
    violation: {
      id: "non-text-contrast",
      impact: "serious",
      description:
        "UI control chrome does not meet 3:1 contrast against its background in default, hover, or selected state (WCAG 1.4.11).",
      help: "Increase border or adjacent background contrast for interactive controls in every non-disabled state.",
      nodes,
    },
  };
}

/** Rendered, enabled controls, grouped by what a stylesheet can select them on: one hover per group. */
function groupLookalikes(locators: Locator): Promise<number[][]> {
  return locators.evaluateAll((controls) => {
    const groups = new Map<string, number[]>();
    controls.forEach((el, index) => {
      const box = el.getBoundingClientRect();
      // Skip links parked outside the page: no pointer can ever reach them.
      const offPage =
        box.right + window.scrollX <= 0 ||
        box.bottom + window.scrollY <= 0 ||
        (box.width <= 1 && box.height <= 1);
      if (
        offPage ||
        el.matches(':disabled, [aria-disabled="true"]') ||
        el.getClientRects().length === 0 ||
        getComputedStyle(el).visibility === "hidden"
      ) {
        return;
      }
      const look = [el, el.parentElement]
        .map((node) => {
          const copy = node?.cloneNode(false) as Element | undefined;
          for (const name of ["href", "aria-label", "title", "name", "value"]) {
            copy?.removeAttribute(name);
          }
          return copy?.outerHTML ?? "";
        })
        .join("");
      const key = `${look}${getComputedStyle(el).backgroundColor}${getComputedStyle(el).borderColor}`;
      groups.set(key, [...(groups.get(key) ?? []), index]);
    });
    return [...groups.values()];
  });
}

async function hoverFirstReachable(
  locators: Locator,
  indexes: readonly number[],
): Promise<Locator | null> {
  for (const index of indexes.slice(0, HOVER_TRIES)) {
    const locator = locators.nth(index);
    try {
      await locator.hover({ timeout: 800 });
      return locator;
    } catch {
      // Covered or moving: try the next one that looks the same.
    }
  }
  return null;
}

async function collectCurrentHits(page: Page): Promise<{
  violations: ContrastHit[];
  controlCount: number;
  borderSample: string;
}> {
  return pageEvaluateWithHitCapture(
    page,
    (captureHit, { weakBoundarySrc, controlSelector }) => {
      const weakRatioOf = new Function(`return ${weakBoundarySrc}`)() as (
        el: Element,
      ) => number | null;

      function isDisabled(el: Element): boolean {
        return (
          (el instanceof HTMLButtonElement && el.disabled) ||
          (el instanceof HTMLInputElement && el.disabled) ||
          (el instanceof HTMLSelectElement && el.disabled) ||
          (el instanceof HTMLTextAreaElement && el.disabled) ||
          el.getAttribute("aria-disabled") === "true"
        );
      }

      function chromeState(el: Element): "default" | "selected" {
        if (
          el.getAttribute("aria-pressed") === "true" ||
          el.getAttribute("aria-selected") === "true" ||
          (el instanceof HTMLInputElement && el.checked)
        ) {
          return "selected";
        }
        return "default";
      }

      const violations: ContrastHit[] = [];
      const controls = Array.from(document.querySelectorAll(controlSelector));
      const first = controls[0];
      const borderSample =
        first instanceof HTMLElement
          ? getComputedStyle(first).borderTopColor
          : "";
      for (const el of controls) {
        if (!(el instanceof HTMLElement)) continue;
        if (isDisabled(el)) continue;
        // Not rendered at this viewport: no boundary to measure.
        if (el.getClientRects().length === 0) continue;
        if (getComputedStyle(el).visibility === "hidden") continue;
        const ratio = weakRatioOf(el);
        if (ratio === null) continue;

        const captured = captureHit(el);
        violations.push({
          ...captured,
          state: chromeState(el),
          ratio,
        });
        if (violations.length >= 5) break;
      }
      return { violations, controlCount: controls.length, borderSample };
    },
    {
      weakBoundarySrc: WEAK_BOUNDARY_SRC,
      controlSelector: NON_TEXT_CONTRAST_CONTROL_SELECTOR,
    },
  );
}

async function collectHoverHit(locator: Locator): Promise<ContrastHit | null> {
  return locatorEvaluateWithHitCapture(
    locator,
    (captureHit, el, weakBoundarySrc) => {
      const weakRatioOf = new Function(`return ${weakBoundarySrc}`)() as (
        el: Element,
      ) => number | null;
      const ratio = weakRatioOf(el);
      if (ratio === null) return null;
      return { ...captureHit(el), state: "hover" as const, ratio };
    },
    WEAK_BOUNDARY_SRC,
  );
}
