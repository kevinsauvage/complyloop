import type { Page } from "playwright-core";

import { type CapturedHit } from "./hit-capture.ts";
import { pageEvaluateWithHitCapture } from "./hit-capture-evaluate.ts";
import type { CustomViolation, CustomViolationNode } from "./types.ts";

export interface FocusStyleSnapshot {
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  boxShadow: string;
  borderTopWidth: string;
  borderTopColor: string;
  borderRightWidth: string;
  borderRightColor: string;
  borderBottomWidth: string;
  borderBottomColor: string;
  borderLeftWidth: string;
  borderLeftColor: string;
  backgroundColor: string;
}

export function snapshotFocusStyles(
  style: FocusStyleSnapshot,
): FocusStyleSnapshot {
  return {
    outlineStyle: style.outlineStyle,
    outlineWidth: style.outlineWidth,
    outlineColor: style.outlineColor,
    boxShadow: style.boxShadow,
    borderTopWidth: style.borderTopWidth,
    borderTopColor: style.borderTopColor,
    borderRightWidth: style.borderRightWidth,
    borderRightColor: style.borderRightColor,
    borderBottomWidth: style.borderBottomWidth,
    borderBottomColor: style.borderBottomColor,
    borderLeftWidth: style.borderLeftWidth,
    borderLeftColor: style.borderLeftColor,
    backgroundColor: style.backgroundColor,
  };
}

/** The indicator is the difference between focused and unfocused styles; self-contained for `page.evaluate`. */
export function hasVisibleFocusIndicator(
  focused: FocusStyleSnapshot,
  unfocused: FocusStyleSnapshot,
): boolean {
  function transparent(color: string): boolean {
    if (color === "transparent") return true;
    const match =
      /rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*([\d.]+))?\s*\)/.exec(
        color,
      );
    if (!match) return false;
    return match[1] !== undefined && Number(match[1]) === 0;
  }

  function outlineVisible(snapshot: FocusStyleSnapshot): boolean {
    if (snapshot.outlineStyle === "auto") return true;
    if (snapshot.outlineStyle === "none") return false;
    if ((parseFloat(snapshot.outlineWidth) || 0) <= 0) return false;
    return !transparent(snapshot.outlineColor);
  }

  if (outlineVisible(focused)) {
    const appeared =
      focused.outlineStyle !== unfocused.outlineStyle ||
      focused.outlineWidth !== unfocused.outlineWidth ||
      focused.outlineColor !== unfocused.outlineColor;
    if (appeared) return true;
  }

  if (
    focused.boxShadow !== unfocused.boxShadow &&
    focused.boxShadow !== "none"
  ) {
    return true;
  }

  const borderChanged =
    focused.borderTopWidth !== unfocused.borderTopWidth ||
    focused.borderTopColor !== unfocused.borderTopColor ||
    focused.borderRightWidth !== unfocused.borderRightWidth ||
    focused.borderRightColor !== unfocused.borderRightColor ||
    focused.borderBottomWidth !== unfocused.borderBottomWidth ||
    focused.borderBottomColor !== unfocused.borderBottomColor ||
    focused.borderLeftWidth !== unfocused.borderLeftWidth ||
    focused.borderLeftColor !== unfocused.borderLeftColor;
  if (borderChanged) {
    const width =
      parseFloat(focused.borderTopWidth) ||
      parseFloat(focused.borderRightWidth) ||
      parseFloat(focused.borderBottomWidth) ||
      parseFloat(focused.borderLeftWidth) ||
      0;
    if (width > 0 && !transparent(focused.borderTopColor)) return true;
  }

  return focused.backgroundColor !== unfocused.backgroundColor;
}

export function isSuspectedKeyboardTrap(
  sequence: readonly string[],
  tailLength = 12,
  maxUniqueFocusables = 2,
): boolean {
  const tail = sequence.slice(-tailLength);
  if (tail.includes("modal")) return false;
  const unique = new Set(
    tail.filter((key) => key !== "body" && key !== "modal"),
  );
  return unique.size <= maxUniqueFocusables;
}

/** A walk over budget is reported as truncated, never as a pass. */
export const MAX_FOCUS_TAB_STEPS = 200;
const SNAPSHOT_FOCUS_STYLES_SOURCE = snapshotFocusStyles.toString();
const HAS_VISIBLE_FOCUS_INDICATOR_SOURCE = hasVisibleFocusIndicator.toString();
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** One shared Tab walk for every focus check: a quarter of the round trips. */
export async function focusCustomViolations(
  page: Page,
  options: { maxStops?: number } = {},
): Promise<CustomViolation[]> {
  const violations: CustomViolation[] = [];

  const collected = await collectFocusWalkViolations(
    page,
    options.maxStops ?? MAX_FOCUS_TAB_STEPS,
  );
  if (collected.visible.length > 0) {
    violations.push({
      id: "focus-visible",
      impact: "serious",
      description:
        "Focused element looks exactly the same as when it is not focused.",
      help: "Keyboard users must see which control has focus (WCAG 2.4.7).",
      nodes: collected.visible,
    });
  }

  if (collected.undecided.length > 0) {
    violations.push({
      id: "focus-visible",
      advisory: true,
      impact: "minor",
      description:
        "These controls have no focus style of their own, and there was no time left to compare how they look.",
      help: "Check by hand that each of them visibly changes when it has focus (WCAG 2.4.7).",
      nodes: collected.undecided,
    });
  }

  if (collected.trap) {
    violations.push({
      id: "keyboard-trap",
      impact: "critical",
      description:
        "Keyboard focus appears trapped in a small set of elements and cannot reach the rest of the page.",
      help: "Users must be able to Tab away from every widget except intentional modal dialogs (WCAG 2.1.2).",
      nodes: [collected.trap],
    });
  }

  if (collected.obscured.length > 0) {
    violations.push({
      id: "focus-not-obscured",
      impact: "serious",
      description:
        "Focused control is entirely covered by another element (sticky header, banner, or overlay).",
      help: "Focused controls must not be fully hidden by other content (WCAG 2.4.11).",
      nodes: collected.obscured,
    });
  }

  if (collected.removed.length > 0) {
    violations.push({
      id: "focus-removed",
      impact: "serious",
      description:
        "A script took focus away from an element as soon as it received it.",
      help: "Do not remove focus from a focused element; focus must stay where the user put it (RGAA 7.3.2).",
      nodes: collected.removed,
    });
  }

  if (collected.truncated) {
    violations.push(...focusWalkAdvisories(collected.truncated));
  }

  return violations;
}

/** A truncated walk leaves every focus check unverified: `needs_review`, not a pass. */
function focusWalkAdvisories(truncated: {
  walkedStops: number;
  focusableCount: number;
}): CustomViolation[] {
  const context = `Focus walk stopped after ${truncated.walkedStops} Tab stops; the page has ${truncated.focusableCount} focusable elements.`;
  const node: CustomViolationNode = {
    html: "<body>",
    target: ["body"],
    failureSummary: context,
  };
  return [
    {
      id: "focus-visible",
      advisory: true,
      impact: "minor",
      description: context,
      help: "The tab order is longer than the runtime walk budget, so focus indicators beyond the walked stops were not checked. Review the remaining controls manually.",
      nodes: [node],
    },
    {
      id: "keyboard-trap",
      advisory: true,
      impact: "minor",
      description: context,
      help: "Keyboard traps past the walked stops were not checked. Review the remaining controls manually.",
      nodes: [node],
    },
    {
      id: "focus-not-obscured",
      advisory: true,
      impact: "minor",
      description: context,
      help: "Focused controls past the walked stops were not checked for being covered. Review the remaining controls manually.",
      nodes: [node],
    },
  ];
}

function toViolationNode(capture: CapturedHit): CustomViolationNode {
  return {
    html: capture.html,
    target: [capture.selector],
    elementLabel: capture.elementLabel,
    failureSummary: capture.context,
  };
}

interface FocusStopHit {
  key: string;
  capture: CapturedHit;
}

interface FocusStopResult {
  sequenceKey: string;
  visible: FocusStopHit | null;
  obscured: FocusStopHit | null;
}

function takeFocusHit(
  hit: FocusStopHit | null,
  seen: Set<string>,
  nodes: CustomViolationNode[],
): boolean {
  if (!hit || seen.has(hit.key)) return false;
  seen.add(hit.key);
  nodes.push(toViolationNode(hit.capture));
  return true;
}

type FocusWindow = Window & { __focusSuspects?: Record<string, Element> };

const FOCUS_PIXEL_BUDGET_MS = 20_000;

/**
 * Settles what styles cannot: a ring on a parent, sibling or pseudo-element, an underline. The
 * focused look must also come back a second time, or the change was the page's own movement.
 */
async function changesPixelsOnFocus(page: Page, key: string): Promise<boolean> {
  const clip = await page.evaluate((selector) => {
    const el = (window as FocusWindow).__focusSuspects?.[selector];
    if (!(el instanceof HTMLElement) || !el.isConnected) return null;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const near = [
      el,
      el.previousElementSibling,
      el.nextElementSibling,
      el.parentElement,
      ...Array.from((el as HTMLInputElement).labels ?? []),
    ];
    const boxes = near
      .filter((node) => node !== null)
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
    if (boxes.length === 0) return null;
    const pad = 8;
    const left = Math.max(0, Math.min(...boxes.map((b) => b.left)) - pad);
    const top = Math.max(0, Math.min(...boxes.map((b) => b.top)) - pad);
    const right = Math.min(
      window.innerWidth,
      Math.max(...boxes.map((b) => b.right)) + pad,
    );
    const bottom = Math.min(
      window.innerHeight,
      Math.max(...boxes.map((b) => b.bottom)) + pad,
    );
    return right - left < 1 || bottom - top < 1
      ? null
      : { x: left, y: top, width: right - left, height: bottom - top };
  }, key);
  if (!clip) return false;

  const look = async (focused: boolean): Promise<Buffer> => {
    await page.evaluate(
      ({ selector, focused }) => {
        const el = (window as FocusWindow).__focusSuspects?.[selector];
        if (!(el instanceof HTMLElement)) return;
        if (focused) el.focus({ preventScroll: true });
        else el.blur();
      },
      { selector: key, focused },
    );
    return page.screenshot({ clip, animations: "disabled" });
  };
  const withFocus = await look(true);
  const without = await look(false);
  if (withFocus.equals(without)) return false;
  return withFocus.equals(await look(true));
}

async function collectFocusWalkViolations(
  page: Page,
  maxTabStops: number,
): Promise<{
  visible: CustomViolationNode[];
  undecided: CustomViolationNode[];
  trap: CustomViolationNode | null;
  obscured: CustomViolationNode[];
  removed: CustomViolationNode[];
  truncated: { walkedStops: number; focusableCount: number } | null;
}> {
  const visible: CustomViolationNode[] = [];
  const obscured: CustomViolationNode[] = [];
  const seenVisible = new Set<string>();
  const seenObscured = new Set<string>();
  const sequence: string[] = [];

  const focusableCount = await page.evaluate(
    (selector) =>
      Array.from(document.querySelectorAll(selector)).filter(
        (el) =>
          el.getClientRects().length > 0 &&
          getComputedStyle(el).visibility !== "hidden" &&
          !el.closest("[inert]"),
      ).length,
    FOCUSABLE_SELECTOR,
  );

  await page.evaluate(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement) el.blur();
  });

  await page.evaluate(() => {
    const lost: Element[] = [];
    (window as unknown as { __focusLost: Element[] }).__focusLost = lost;
    let inputs = 0;
    let focused: { el: Element; inputs: number } | null = null;
    for (const type of ["keydown", "pointerdown"]) {
      document.addEventListener(type, () => (inputs += 1), true);
    }
    document.addEventListener(
      "focus",
      (event) => {
        if (event.target instanceof HTMLElement) {
          focused = { el: event.target, inputs };
        }
      },
      true,
    );
    // A blur with no key or pointer input since the focus is a script's doing.
    document.addEventListener(
      "blur",
      (event) => {
        // Native media controls move focus around inside the element.
        if (event.target instanceof HTMLMediaElement) return;
        if (focused?.el === event.target && focused.inputs === inputs) {
          if (event.target instanceof Element && event.target.isConnected) {
            lost.push(event.target);
          }
        }
      },
      true,
    );
  });

  // A smooth scroll leaves a focused control mid-animation under a fixed bar
  // that it ends up clear of.
  const previousScrollBehavior = await page.evaluate(() => {
    const root = document.documentElement;
    const previous = root.style.getPropertyValue("scroll-behavior");
    root.style.setProperty("scroll-behavior", "auto", "important");
    return previous;
  });

  const unfocusedSnapshots = await page.evaluate(
    ({ snapshotSrc, selector }) => {
      const snapshot = new Function(
        `return (${snapshotSrc})`,
      )() as typeof snapshotFocusStyles;
      return Array.from(document.querySelectorAll(selector)).map((el) =>
        snapshot(getComputedStyle(el)),
      );
    },
    {
      snapshotSrc: SNAPSHOT_FOCUS_STYLES_SOURCE,
      selector: FOCUSABLE_SELECTOR,
    },
  );

  // Walk the whole tab order: stopping at the first quiet stop skipped everything past ~10 stops.
  const maxStops = Math.min(maxTabStops, Math.max(focusableCount + 2, 14));
  try {
    for (let stop = 0; stop < maxStops; stop++) {
      await page.keyboard.press("Tab");
      const result: FocusStopResult = await pageEvaluateWithHitCapture(
        page,
        (captureHit, { snapshotSrc, indicatorSrc, selector, unfocused }) => {
          const snapshot = new Function(
            `return (${snapshotSrc})`,
          )() as typeof snapshotFocusStyles;
          const indicatorVisible = new Function(
            `return (${indicatorSrc})`,
          )() as typeof hasVisibleFocusIndicator;

          function sequenceKey(): string {
            const active = document.activeElement;
            if (!active || active === document.body) return "body";
            if (
              active.closest('[aria-modal="true"]') !== null ||
              active.closest("dialog[open]") !== null
            ) {
              return "modal";
            }
            // Identity is tab-order position: tag + class merged sibling links and faked cycling.
            const position = Array.from(
              document.querySelectorAll(selector),
            ).indexOf(active);
            if (position >= 0) return `#${position}`;
            const html = active as HTMLElement;
            return `${html.tagName.toLowerCase()}:${html.id}:${html.className}`;
          }

          function pointObscured(
            target: Element,
            x: number,
            y: number,
          ): boolean {
            const top = document.elementFromPoint(x, y);
            if (!top) return false;
            return (
              top !== target && !target.contains(top) && !top.contains(target)
            );
          }

          // WCAG 2.4.11 fails only when the control is entirely hidden, so every sample point must be covered.
          function fullyObscuredAt(
            target: Element,
          ): { x: number; y: number; corner: string } | undefined {
            const rect = target.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return undefined;
            const points = [
              { corner: "top-left", x: rect.left + 1, y: rect.top + 1 },
              { corner: "top-right", x: rect.right - 1, y: rect.top + 1 },
              { corner: "bottom-left", x: rect.left + 1, y: rect.bottom - 1 },
              { corner: "bottom-right", x: rect.right - 1, y: rect.bottom - 1 },
              {
                corner: "center",
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
              },
            ];
            if (
              !points.every((point) => pointObscured(target, point.x, point.y))
            )
              return undefined;
            return points[points.length - 1];
          }

          const key = sequenceKey();
          const none = {
            sequenceKey: key,
            visible: null,
            obscured: null,
          };

          const el = document.activeElement;
          if (
            !el ||
            el === document.body ||
            el === document.documentElement ||
            !(el instanceof HTMLElement)
          ) {
            return none;
          }
          if (!el.matches(":focus-visible")) return none;

          // Settle the focus ring's transitions, or we measure frame zero.
          for (const animation of el.getAnimations()) {
            if (animation instanceof CSSTransition) {
              try {
                animation.finish();
              } catch {
                // Not finishable (zero-length or already idle): nothing to settle.
              }
            }
          }

          let visibleHit: FocusStopHit | null = null;
          const focusables = Array.from(document.querySelectorAll(selector));
          const rest = unfocused[focusables.indexOf(el)];
          if (rest) {
            const focused = snapshot(getComputedStyle(el));
            if (!indicatorVisible(focused, rest)) {
              const capture = captureHit(el);
              visibleHit = { key: capture.selector, capture };
              ((window as FocusWindow).__focusSuspects ??= {})[
                capture.selector
              ] = el;
            }
          }

          let obscuredHit: FocusStopHit | null = null;
          const obscuredAt = fullyObscuredAt(el);
          if (obscuredAt) {
            const capture = captureHit(el, { obscuredAt });
            obscuredHit = { key: capture.selector, capture };
          }

          return {
            sequenceKey: key,
            visible: visibleHit,
            obscured: obscuredHit,
          };
        },
        {
          snapshotSrc: SNAPSHOT_FOCUS_STYLES_SOURCE,
          indicatorSrc: HAS_VISIBLE_FOCUS_INDICATOR_SOURCE,
          selector: FOCUSABLE_SELECTOR,
          unfocused: unfocusedSnapshots,
        },
      );
      sequence.push(result.sequenceKey);
      takeFocusHit(result.visible, seenVisible, visible);
      takeFocusHit(result.obscured, seenObscured, obscured);
    }
  } finally {
    await page.evaluate((previous) => {
      const root = document.documentElement;
      if (previous) root.style.setProperty("scroll-behavior", previous);
      else root.style.removeProperty("scroll-behavior");
    }, previousScrollBehavior);
  }

  const removed = (
    await pageEvaluateWithHitCapture(page, (captureHit) => {
      const lost = (window as unknown as { __focusLost?: Element[] })
        .__focusLost;
      return [...new Set(lost ?? [])].slice(0, 5).map((el) => captureHit(el));
    })
  ).map(toViolationNode);

  let trap: CustomViolationNode | null = null;
  if (focusableCount >= 3 && isSuspectedKeyboardTrap(sequence)) {
    const trapHit = await pageEvaluateWithHitCapture(page, (captureHit) => {
      function isIntentionalModalTrap(el: Element | null): boolean {
        if (!el) return false;
        return (
          el.closest('[aria-modal="true"]') !== null ||
          el.closest("dialog[open]") !== null
        );
      }

      const el = document.activeElement;
      if (!el || el === document.body || isIntentionalModalTrap(el))
        return null;
      if (!(el instanceof HTMLElement)) return null;
      return captureHit(el);
    });
    trap = trapHit ? toViolationNode(trapHit) : null;
  }

  // Last: it moves focus itself, which the trap and focus-removed checks must not see.
  const confirmed: CustomViolationNode[] = [];
  const undecided: CustomViolationNode[] = [];
  const deadline = Date.now() + FOCUS_PIXEL_BUDGET_MS;
  for (const node of visible) {
    if (Date.now() > deadline) undecided.push(node);
    else if (!(await changesPixelsOnFocus(page, node.target[0] ?? ""))) {
      confirmed.push(node);
    }
  }

  return {
    visible: confirmed,
    undecided,
    trap,
    obscured,
    removed,
    truncated:
      focusableCount + 2 > maxStops
        ? { walkedStops: maxStops, focusableCount }
        : null,
  };
}
