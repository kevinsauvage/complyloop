import type { Page } from "playwright-core";

import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

const LANDSCAPE = { width: 844, height: 390 } as const;
const PORTRAIT = { width: 390, height: 844 } as const;

interface ContentSnapshot {
  words: string[];
  controls: string[];
}

function snapshotVisibleContent(): ContentSnapshot {
  const words = new Set<string>();
  const controls = new Set<string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || ["SCRIPT", "STYLE", "NOSCRIPT"].includes(parent.tagName)) {
      continue;
    }
    if (!parent.checkVisibility({ visibilityProperty: true })) continue;
    for (const word of (node.textContent ?? "").toLowerCase().split(/\s+/)) {
      if (word.length >= 3) words.add(word);
    }
  }
  for (const el of Array.from(
    document.querySelectorAll(
      "a[href], button, input:not([type=hidden]), select, textarea, [role=button]",
    ),
  )) {
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    const name = (
      el.getAttribute("aria-label") ??
      el.textContent ??
      el.getAttribute("value") ??
      el.getAttribute("title") ??
      ""
    )
      .trim()
      .toLowerCase();
    if (name) controls.add(name);
  }
  return { words: [...words], controls: [...controls] };
}

function hasOrientationMediaQuery(): boolean {
  function inRules(rules: CSSRuleList): boolean {
    for (const rule of Array.from(rules)) {
      if (
        rule instanceof CSSMediaRule &&
        /orientation/i.test(rule.conditionText)
      ) {
        return true;
      }
      if ("cssRules" in rule && inRules((rule as CSSGroupingRule).cssRules)) {
        return true;
      }
    }
    return false;
  }
  for (const sheet of Array.from(document.styleSheets)) {
    if (/orientation/i.test(sheet.media.mediaText)) return true;
    try {
      if (inRules(sheet.cssRules)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

/**
 * RGAA 13.9.1: the content is the same in portrait and landscape. Pages with no
 * orientation media query differ between the two only by width, which the
 * criterion does not regulate, so they are not rendered twice.
 */
export async function orientationContentViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const original = page.viewportSize();
  try {
    if (!(await page.evaluate(hasOrientationMediaQuery))) return null;
    await page.setViewportSize(LANDSCAPE);
    const landscape = await page.evaluate(snapshotVisibleContent);
    await page.setViewportSize(PORTRAIT);
    const portrait = await page.evaluate(snapshotVisibleContent);
    const only = (a: string[], b: string[]) => {
      const other = new Set(b);
      return a.filter((item) => !other.has(item));
    };
    const lostWords =
      only(landscape.words, portrait.words).length +
      only(portrait.words, landscape.words).length;
    const lostControls =
      only(landscape.controls, portrait.controls).length +
      only(portrait.controls, landscape.controls).length;
    if (lostWords < 3 && lostControls < 1) return null;
    const hit = await pageEvaluateWithHitCapture(page, (captureHit) =>
      captureHit(document.documentElement),
    );
    return {
      id: "orientation-content",
      impact: "moderate",
      description: `Content differs between landscape and portrait: ${lostWords} words and ${lostControls} controls are visible in only one orientation.`,
      help: "The same content and controls must be available in both orientations (RGAA 13.9.1).",
      nodes: toViolationNodes([hit]),
    };
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

/**
 * RGAA 10.4: text enlarged to 200 % stays complete. A headless browser has no
 * text-only zoom, so every font size is doubled in place and clipped text is
 * flagged for a person to confirm.
 */
export async function textZoomViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const selector = "p, li, label, button, a, h1, h2, h3, h4, h5, h6, td, th";
    function clipped(el: HTMLElement): boolean {
      const style = getComputedStyle(el);
      return (
        (el.scrollHeight > el.clientHeight + 2 ||
          el.scrollWidth > el.clientWidth + 2) &&
        (style.overflowX === "hidden" ||
          style.overflowX === "clip" ||
          style.overflowY === "hidden" ||
          style.overflowY === "clip")
      );
    }
    const all = Array.from(
      document.body.querySelectorAll<HTMLElement>("*"),
    ).slice(0, 3000);
    const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize));
    const before = new Set(
      Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
        clipped,
      ),
    );
    const saved = all.map((el) => [
      el.style.getPropertyValue("font-size"),
      el.style.getPropertyPriority("font-size"),
    ]);
    all.forEach((el, index) =>
      el.style.setProperty("font-size", `${sizes[index]! * 2}px`, "important"),
    );
    const clippedEls: HTMLElement[] = [];
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>(selector),
    )) {
      if (clippedEls.length >= 5) break;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || before.has(el)) continue;
      if (clipped(el)) clippedEls.push(el);
    }
    all.forEach((el, index) => {
      const [value, priority] = saved[index]!;
      if (value) el.style.setProperty("font-size", value, priority);
      else el.style.removeProperty("font-size");
    });
    return clippedEls.map((el) => captureHit(el));
  });
  if (hits.length === 0) return null;
  return {
    id: "text-zoom",
    impact: "moderate",
    description:
      "With every font size doubled, some text is cut off by a fixed-size box.",
    help: "Text enlarged to 200 % must stay complete: avoid fixed heights and hidden overflow on text containers (RGAA 10.4).",
    nodes: toViolationNodes(hits),
  };
}
