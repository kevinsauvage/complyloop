import type { Page } from "playwright-core";

import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

/**
 * RGAA 10.14: content that a `:hover` rule reveals must also show on focus.
 * Style sheets from another origin cannot be read, so they are never judged.
 */
export async function cssHoverRevealViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const REVEALING = [
      "display",
      "visibility",
      "opacity",
      "height",
      "max-height",
      "clip",
      "clip-path",
      "transform",
      "top",
      "left",
      "right",
      "bottom",
    ];
    const styleRules: CSSStyleRule[] = [];
    let readable = true;
    function walk(rules: CSSRuleList): void {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule) styleRules.push(rule);
        else if (rule instanceof CSSMediaRule) {
          if (matchMedia(rule.media.mediaText).matches) walk(rule.cssRules);
        } else if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
      }
    }
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        walk(sheet.cssRules);
      } catch {
        readable = false;
      }
    }
    // A sheet from another origin may hold the focus twin: do not judge.
    if (!readable) return [];
    const STATE = /:(?:hover|focus-within|focus-visible|focus)\b/g;
    const FOCUS_PSEUDO = /(?<!\\):(?:focus-within|focus-visible|focus)\b/g;
    const STATE_CLASS =
      /(^|[.\s-])(hover|focus-within|focus-visible|focus)\\:/g;
    const normalize = (selector: string): string =>
      selector
        .replace(STATE, ":state")
        .replace(
          /(group|peer)-(hover|focus-within|focus-visible|focus)((?:\\\/[\w-]+)?)\\:/g,
          "$1-state$3\\:",
        )
        .replace(STATE_CLASS, "$1state\\:");
    const revealingProps = (rule: CSSStyleRule): string[] =>
      REVEALING.filter((prop) => rule.style.getPropertyValue(prop) !== "");
    const focusTwins = new Set<string>();
    const focusRevealing: { selector: string; props: string[] }[] = [];
    for (const rule of styleRules) {
      const props = revealingProps(rule);
      for (const part of rule.selectorText.split(",")) {
        if (!/:focus/.test(part)) continue;
        focusTwins.add(normalize(part.trim()));
        if (props.length > 0) {
          focusRevealing.push({
            selector: part.trim().replace(FOCUS_PSEUDO, ""),
            props,
          });
        }
      }
    }
    function revealsOnOwnFocus(el: Element, props: string[]): boolean {
      return focusRevealing.some((focus) => {
        if (!focus.props.some((prop) => props.includes(prop))) return false;
        try {
          return el.matches(focus.selector);
        } catch {
          return false;
        }
      });
    }
    function isDecorative(el: Element): boolean {
      if ((el.textContent ?? "").trim() !== "") return false;
      if (
        el.querySelector(
          "a[href], button, input, select, textarea, [tabindex]",
        ) !== null
      ) {
        return false;
      }
      if (el.closest('[aria-hidden="true"]') !== null) return true;
      return (
        el.querySelector(
          '[aria-label], [aria-labelledby], [role="img"]:not([aria-hidden="true"]), img:not([alt=""]):not([aria-hidden="true"]), svg:not([aria-hidden="true"])',
        ) === null
      );
    }
    const found: ReturnType<typeof captureHit>[] = [];
    for (const rule of styleRules) {
      const props = revealingProps(rule);
      if (props.length === 0) continue;
      for (const selector of rule.selectorText.split(",")) {
        const part = selector.trim();
        if (!part.includes(":hover")) continue;
        // `a:hover { … }` restyles the thing being hovered; it reveals
        // nothing. Only a different element (`a:hover + .tip`) can appear.
        if (/:hover[^\s>+~]*$/.test(part)) continue;
        if (focusTwins.has(normalize(part))) continue;
        let targets: Element[] = [];
        try {
          targets = Array.from(
            document.querySelectorAll(part.replaceAll(":hover", "")),
          ).slice(0, 20);
        } catch {
          targets = [];
        }
        // A rule that matches nothing here, or whose targets are all already
        // visible (a dimmed control brightening), reveals nothing.
        const target = targets.find((el) => {
          if (isDecorative(el) || revealsOnOwnFocus(el, props)) return false;
          if (
            !el.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            })
          ) {
            return true;
          }
          const style = getComputedStyle(el);
          if (parseFloat(style.opacity) < 0.1) return true;
          if (/^inset\(\s*(50|100)%/.test(style.clipPath)) return true;
          const rect = el.getBoundingClientRect();
          return (
            (rect.width === 0 || rect.height === 0) &&
            (el.textContent ?? "").trim() !== ""
          );
        });
        if (target && found.length < 5) found.push(captureHit(target));
      }
    }
    return found;
  });
  if (hits.length === 0) return null;
  return {
    id: "css-hover-reveal",
    impact: "moderate",
    description:
      "A CSS :hover rule changes how content is shown, and no matching :focus or :focus-within rule exists.",
    help: "Content that appears on hover must also appear on keyboard focus (RGAA 10.14).",
    nodes: toViolationNodes(hits),
  };
}

/**
 * RGAA 10.5: a declared text colour comes with a declared background somewhere
 * on the element or its ancestors. The reverse (a background with the colour on
 * descendants) is not judged: utility CSS sets them on different elements.
 */
export async function cssColorBackgroundViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const colorEls = new Set<Element>();
    const backgroundEls = new Set<Element>();
    let readable = true;
    let budget = 8000;
    let exhausted = false;
    function addMatches(
      rule: CSSStyleRule,
      color: boolean,
      background: boolean,
    ): void {
      if (rule.selectorText.includes("::")) return;
      if (budget <= 0) {
        exhausted = true;
        return;
      }
      budget -= 1;
      let matches: Element[] = [];
      try {
        matches = Array.from(document.querySelectorAll(rule.selectorText));
      } catch {
        return;
      }
      for (const el of matches) {
        if (color) colorEls.add(el);
        if (background) backgroundEls.add(el);
      }
    }
    const declared = (value: string): boolean =>
      value !== "" &&
      !/^(inherit|initial|unset|revert|transparent|currentcolor|none)$/i.test(
        value.trim(),
      );
    function walk(rules: CSSRuleList): void {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSMediaRule) {
          if (matchMedia(rule.media.mediaText).matches) walk(rule.cssRules);
        } else if (rule instanceof CSSStyleRule) {
          const style = rule.style;
          const hasBackground =
            declared(style.getPropertyValue("background")) ||
            declared(style.getPropertyValue("background-color")) ||
            declared(style.getPropertyValue("background-image"));
          const hasColor = declared(style.getPropertyValue("color"));
          if (hasColor || hasBackground)
            addMatches(rule, hasColor, hasBackground);
        } else if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
      }
    }
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        walk(sheet.cssRules);
      } catch {
        readable = false;
      }
    }
    // A sheet from another origin may hold the missing half: do not judge.
    // A truncated scan would report a half that was only never reached.
    if (!readable || exhausted) return [];
    for (const el of Array.from(document.querySelectorAll("[style]"))) {
      const inline = (el as HTMLElement).style;
      if (declared(inline.color)) colorEls.add(el);
      if (
        declared(inline.backgroundColor) ||
        declared(inline.backgroundImage)
      ) {
        backgroundEls.add(el);
      }
    }
    function declaredOnChain(el: Element, set: Set<Element>): boolean {
      for (let n: Element | null = el; n; n = n.parentElement) {
        if (set.has(n)) return true;
      }
      return false;
    }
    const candidates = new Set<Element>();
    for (const el of colorEls) {
      if (!declaredOnChain(el, backgroundEls)) candidates.add(el);
    }
    // Report the topmost element of a chain, not every inheriting descendant.
    const found: ReturnType<typeof captureHit>[] = [];
    for (const el of candidates) {
      let covered = false;
      for (let n = el.parentElement; n; n = n.parentElement) {
        if (candidates.has(n)) covered = true;
      }
      if (!covered && found.length < 5) found.push(captureHit(el));
    }
    return found;
  });
  if (hits.length === 0) return null;
  return {
    id: "css-color-background",
    impact: "moderate",
    description:
      "A text colour is declared with no background declared on the element or its ancestors.",
    help: "Declare a text colour and a background together so a user stylesheet cannot make the text unreadable (RGAA 10.5).",
    nodes: toViolationNodes(hits),
  };
}
