/** Pass drops the node, fail promotes it, anything ambiguous stays needs-review. Never throws. */
import type { Page } from "playwright-core";

import { parseCssColor } from "./css-color.ts";
import type { AxeViolationLike } from "./findings.ts";

const MAX_CONTRAST_NODES = 300;
const BUDGET_MS = 25_000;

export interface ResolvedIncomplete {
  incomplete: AxeViolationLike[];
  confirmed: AxeViolationLike[];
  /** Measuring scrolled the page: the caller must reload before the focus walk. */
  touchedPage: boolean;
}

type Verdict = "pass" | "fail" | "unsure";

interface PreparedElement {
  rect: { x: number; y: number; width: number; height: number };
  color: { rgb: [number, number, number]; alpha: number } | null;
  gradient: boolean;
  placeholder: { rgb: [number, number, number]; alpha: number } | null;
  fontSize: number;
  fontWeight: number;
}

function selectorOf(target: ReadonlyArray<unknown>): string | null {
  return target.length === 1 && typeof target[0] === "string"
    ? (target[0] as string)
    : null;
}

async function prepareElement(
  page: Page,
  selector: string,
): Promise<PreparedElement | { why: string }> {
  return page.evaluate(
    ({ sel, parseColorSrc }) => {
      const parseColor = new Function(
        "value",
        `const parseCssColor = (${parseColorSrc}); return parseCssColor(value);`,
      ) as (value: string) => {
        rgb: [number, number, number];
        alpha: number;
      } | null;
      let el: Element | null = null;
      try {
        el = document.querySelector(sel);
      } catch {
        return { why: "bad-selector" };
      }
      if (!(el instanceof HTMLElement)) return { why: "not-found" };
      // Settle motion before reading rects and colors. Infinite animations throw.
      for (const animation of document.getAnimations()) {
        if (
          animation instanceof CSSTransition ||
          animation.constructor.name === "CSSAnimation"
        ) {
          try {
            animation.finish();
          } catch {}
        }
      }

      // `instant`: a smooth-scrolling page would still be moving at rect time.
      el.scrollIntoView({
        block: "center",
        inline: "center",
        behavior: "instant",
      });
      const style = getComputedStyle(el);
      let rect = el.getBoundingClientRect();
      const field =
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
        el.value === "" &&
        el.placeholder !== ""
          ? el
          : null;
      // One frame cannot judge a moving gradient or differently colored children.
      const gradient =
        (style.backgroundClip === "text" ||
          style.webkitBackgroundClip === "text") &&
        style.backgroundImage.includes("gradient(") &&
        parseColor(style.color)?.alpha === 0 &&
        !el
          .getAnimations?.({ subtree: true })
          .some((animation) => animation.playState === "running") &&
        [...el.querySelectorAll("*")].every(
          (child) => parseColor(getComputedStyle(child).color)?.alpha === 0,
        );
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let textBox: { l: number; t: number; r: number; b: number } | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!(node.textContent ?? "").trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        // sr-only text: judge the clipping ancestor; a range reports unclipped glyphs.
        let hidden = false;
        for (
          let ancestor = node.parentElement;
          ancestor && ancestor !== el.parentElement;
          ancestor = ancestor.parentElement
        ) {
          const box2 = ancestor.getBoundingClientRect();
          const style2 = getComputedStyle(ancestor);
          if (
            (box2.width <= 2 || box2.height <= 2) &&
            (style2.overflow !== "visible" ||
              style2.clip !== "auto" ||
              style2.clipPath !== "none")
          ) {
            hidden = true;
            break;
          }
        }
        if (hidden) continue;
        textBox = textBox
          ? {
              l: Math.min(textBox.l, box.left),
              t: Math.min(textBox.t, box.top),
              r: Math.max(textBox.r, box.right),
              b: Math.max(textBox.b, box.bottom),
            }
          : { l: box.left, t: box.top, r: box.right, b: box.bottom };
      }
      if (textBox) {
        rect = new DOMRect(
          textBox.l,
          textBox.t,
          textBox.r - textBox.l,
          textBox.b - textBox.t,
        );
      }
      const own = el.getBoundingClientRect();
      const px = (value: string) => Number.parseFloat(value) || 0;
      // A single-line input centers its text, whatever its padding says.
      const middle = Math.max(0, (own.height - px(style.fontSize) * 1.3) / 2);
      const inset = field
        ? {
            l: px(style.borderLeftWidth) + px(style.paddingLeft),
            t:
              field instanceof HTMLInputElement
                ? middle
                : px(style.borderTopWidth) + px(style.paddingTop),
            r: px(style.borderRightWidth) + px(style.paddingRight),
            b:
              field instanceof HTMLInputElement
                ? middle
                : px(style.borderBottomWidth) + px(style.paddingBottom),
          }
        : { l: 0, t: 0, r: 0, b: 0 };
      const bounds =
        gradient || field
          ? {
              l: own.left + inset.l,
              t: own.top + inset.t,
              r: own.right - inset.r,
              b: own.bottom - inset.b,
            }
          : { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity };
      const left = Math.max(0, rect.left, bounds.l);
      const top = Math.max(0, rect.top, bounds.t);
      const right = Math.min(window.innerWidth, rect.right, bounds.r);
      const bottom = Math.min(window.innerHeight, rect.bottom, bounds.b);
      if (right - left < 2 || bottom - top < 2) {
        return {
          why: `off-screen rect=${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)} vp=${window.innerWidth}x${window.innerHeight}`,
        };
      }

      // Read before hiding: computed style is live.
      const color = parseColor(style.color);
      let placeholder: ReturnType<typeof parseColor> = null;
      if (field) {
        const hint = getComputedStyle(field, "::placeholder");
        const parsed = parseColor(hint.color);
        const opacity = Number.parseFloat(hint.opacity);
        placeholder = parsed && {
          rgb: parsed.rgb,
          alpha: parsed.alpha * (Number.isNaN(opacity) ? 1 : opacity),
        };
      }
      const fontSize = Number.parseFloat(style.fontSize);
      const fontWeight = Number.parseInt(style.fontWeight, 10) || 400;

      if (!document.getElementById("cl-probe-style")) {
        const sheet = document.createElement("style");
        sheet.id = "cl-probe-style";
        sheet.textContent =
          "[data-cl-probe], [data-cl-probe] * { color: transparent !important; -webkit-text-fill-color: transparent !important; text-decoration-color: transparent !important; text-shadow: none !important; } [data-cl-covering] { opacity: 0 !important; } [data-cl-probe]::placeholder { color: transparent !important; -webkit-text-fill-color: transparent !important; } [data-cl-probe=gradient] { background-image: none !important; } [data-cl-probe=paint] { -webkit-background-clip: border-box !important; background-clip: border-box !important; } [data-cl-probe=black], [data-cl-probe=black] * { color: #000 !important; -webkit-text-fill-color: #000 !important; background-image: none !important; } [data-cl-probe=white], [data-cl-probe=white] * { color: #fff !important; -webkit-text-fill-color: #fff !important; background-image: none !important; }";
        document.head.appendChild(sheet);
      }
      // A consent banner over the element would be measured instead of its backdrop.
      const events = el.style.pointerEvents;
      el.style.pointerEvents = "auto";
      const box = el.getBoundingClientRect();
      const cover = document.elementFromPoint?.(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      el.style.pointerEvents = events;
      for (
        let node = cover && !el.contains(cover) ? cover : null;
        node && !node.contains(el);
        node = node.parentElement
      ) {
        if (getComputedStyle(node).position === "fixed") {
          node.setAttribute("data-cl-covering", "");
          break;
        }
      }

      el.setAttribute("data-cl-probe", gradient ? "gradient" : "1");
      return {
        rect: {
          x: left,
          y: top,
          // The end of a gradient is often its weakest part: never cut it off.
          width: gradient ? right - left : Math.min(right - left, 800),
          height: gradient ? bottom - top : Math.min(bottom - top, 400),
        },
        color,
        gradient,
        placeholder,
        fontSize,
        fontWeight,
      };
    },
    { sel: selector, parseColorSrc: parseCssColor.toString() },
  );
}

async function releaseElement(page: Page, selector: string): Promise<void> {
  await page
    .evaluate((sel) => {
      try {
        document.querySelector(sel)?.removeAttribute("data-cl-probe");
        for (const node of document.querySelectorAll("[data-cl-covering]")) {
          node.removeAttribute("data-cl-covering");
        }
      } catch {}
    }, selector)
    .catch(() => {});
}

async function judgePixels(
  aux: Page,
  png: Buffer,
  fg:
    | { rgb: [number, number, number]; alpha: number }
    | { png: Buffer; glyphs: [Buffer, Buffer] },
  required: number,
): Promise<{ verdict: Verdict; worst: number; median: number }> {
  return aux.evaluate(
    async ({ b64, color, paint, glyphs, need }) => {
      const read = async (source: string) => {
        const url = `data:image/png;base64,${source}`;
        const bitmap = await createImageBitmap(await (await fetch(url)).blob());
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const data = await read(b64);
      const painted = paint ? await read(paint) : null;
      const [black, white] = await Promise.all((glyphs ?? []).map(read));
      if (!data || (paint && !painted) || (glyphs && (!black || !white))) {
        return { verdict: "unsure" as const, worst: 0, median: 0 };
      }

      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (r: number, g: number, b: number) =>
        0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

      const ratios: number[] = [];
      const pixels = data.length / 4;
      const stride = black ? 1 : Math.max(1, Math.floor(pixels / 20_000));
      for (let p = 0; p < pixels; p += stride) {
        // Only pixels that black and white text paint differently are glyphs.
        if (black && white && white[p * 4]! - black[p * 4]! < 128) continue;
        const r = data[p * 4] ?? 0;
        const g = data[p * 4 + 1] ?? 0;
        const b = data[p * 4 + 2] ?? 0;
        const a = color?.alpha ?? 1;
        const at = (i: 0 | 1 | 2) =>
          color ? color.rgb[i] : (painted?.[p * 4 + i] ?? 0);
        const fr = at(0) * a + r * (1 - a);
        const fg2 = at(1) * a + g * (1 - a);
        const fb = at(2) * a + b * (1 - a);
        const l1 = luminance(fr, fg2, fb);
        const l2 = luminance(r, g, b);
        ratios.push((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05));
      }
      if (ratios.length === 0) {
        return { verdict: "unsure" as const, worst: 0, median: 0 };
      }
      ratios.sort((a, b) => a - b);
      // 2nd percentile: anti-aliased edges must not decide a verdict.
      const worst = ratios[Math.floor(ratios.length * 0.02)] ?? 0;
      const median = ratios[Math.floor(ratios.length / 2)] ?? 0;
      const verdict =
        worst >= need
          ? ("pass" as const)
          : median < need
            ? ("fail" as const)
            : ("unsure" as const);
      return { verdict, worst, median };
    },
    {
      b64: png.toString("base64"),
      color: "png" in fg ? null : fg,
      paint: "png" in fg ? fg.png.toString("base64") : null,
      glyphs:
        "png" in fg ? fg.glyphs.map((shot) => shot.toString("base64")) : null,
      need: required,
    },
  );
}

type ContrastRule = "color-contrast" | "color-contrast-enhanced";

const isContrastRule = (id: string): id is ContrastRule =>
  id === "color-contrast" || id === "color-contrast-enhanced";

function requiredRatio(
  fontSizePx: number,
  fontWeight: number,
  rule: ContrastRule,
): number {
  const large = fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
  if (rule === "color-contrast-enhanced") return large ? 4.5 : 7;
  return large ? 3 : 4.5;
}

const UNMEASURED: Record<ContrastRule, Verdict> = {
  "color-contrast": "unsure",
  "color-contrast-enhanced": "unsure",
};

async function verdictForContrastNode(
  page: Page,
  aux: Page,
  selector: string,
): Promise<Record<ContrastRule, Verdict>> {
  const debug = Boolean(process.env.COMPLYLOOP_DEBUG_RESOLVER);
  let result = await prepareElement(page, selector);
  // Lazily mounted sections may not be in the DOM yet: one short retry.
  if ("why" in result && result.why === "not-found") {
    await page.waitForTimeout(400);
    result = await prepareElement(page, selector);
  }
  if ("why" in result) {
    if (debug) {
      console.info(
        `[resolver] ${selector.slice(0, 60)}: not measurable (${result.why})`,
      );
    }
    return UNMEASURED;
  }
  const prepared = result;
  try {
    if (!prepared.color) {
      if (debug) {
        console.info(
          `[resolver] ${selector.slice(0, 60)}: not measurable (unparsed color)`,
        );
      }
      return UNMEASURED;
    }
    // Other transparent text (translucent pills, animated gradients) stays
    // for manual review rather than a guessed verdict.
    if (prepared.color.alpha === 0 && !prepared.gradient) {
      if (debug) {
        console.info(
          `[resolver] ${selector.slice(0, 60)}: manual review (transparent text color)`,
        );
      }
      return UNMEASURED;
    }
    const shoot = () =>
      page.screenshot({
        clip: prepared.rect,
        animations: "disabled",
        type: "png",
      });
    const png = await shoot();
    let foreground: Parameters<typeof judgePixels>[2] = prepared.color;
    if (prepared.gradient) {
      const shootAs = async (probe: string) => {
        await page.evaluate(
          ([sel, value]) => {
            document.querySelector(sel!)?.setAttribute("data-cl-probe", value!);
          },
          [selector, probe],
        );
        return shoot();
      };
      foreground = {
        png: await shootAs("paint"),
        glyphs: [await shootAs("black"), await shootAs("white")],
      };
    }
    const judge = async (rule: ContrastRule): Promise<Verdict> => {
      const required = requiredRatio(
        prepared.fontSize,
        prepared.fontWeight,
        rule,
      );
      const text = await judgePixels(aux, png, foreground, required);
      let { verdict, worst } = text;
      const { median } = text;
      // Gradients and placeholders only ever clear a node.
      if (prepared.gradient && verdict !== "pass") verdict = "unsure";
      if (prepared.placeholder) {
        const hint = await judgePixels(
          aux,
          png,
          prepared.placeholder,
          required,
        );
        if (verdict !== "pass" || hint.verdict !== "pass") verdict = "unsure";
        worst = Math.min(worst, hint.worst);
      }
      if (debug) {
        console.info(
          `[resolver] ${selector.slice(0, 60)}: ${verdict} worst=${worst.toFixed(2)} median=${median.toFixed(2)} need=${required} fg=${prepared.color?.rgb.join(",")}/${prepared.color?.alpha} rect=${Math.round(prepared.rect.width)}x${Math.round(prepared.rect.height)}`,
        );
      }
      return verdict;
    };
    return {
      "color-contrast": await judge("color-contrast"),
      "color-contrast-enhanced": await judge("color-contrast-enhanced"),
    };
  } finally {
    await releaseElement(page, selector);
  }
}

async function resolveContrast(
  page: Page,
  rule: AxeViolationLike & { id: ContrastRule },
  deadline: number,
  measured: Map<string, Record<ContrastRule, Verdict>>,
): Promise<{
  keep: AxeViolationLike["nodes"];
  fail: AxeViolationLike["nodes"];
  touched: boolean;
}> {
  const keep: AxeViolationLike["nodes"] = [];
  const fail: AxeViolationLike["nodes"] = [];
  const aux = await page.context().newPage();
  try {
    await aux.setContent('<!doctype html><meta charset="utf-8">');
    for (const node of rule.nodes) {
      const selector = selectorOf(node.target);
      if (
        !selector ||
        (!measured.has(selector) &&
          (measured.size >= MAX_CONTRAST_NODES || Date.now() > deadline))
      ) {
        if (process.env.COMPLYLOOP_DEBUG_RESOLVER) {
          console.info(
            `[resolver] kept unmeasured: ${JSON.stringify(node.target).slice(0, 120)} (${selector ? "budget" : "non-document target"})`,
          );
        }
        keep.push(node);
        continue;
      }
      let verdicts = measured.get(selector);
      if (!verdicts) {
        verdicts = await verdictForContrastNode(page, aux, selector).catch(
          () => UNMEASURED,
        );
        measured.set(selector, verdicts);
      }
      const verdict = verdicts[rule.id];
      if (verdict === "fail") fail.push(node);
      else if (verdict === "unsure") keep.push(node);
    }
  } finally {
    await aux.close().catch(() => {});
  }
  return { keep, fail, touched: measured.size > 0 };
}

async function resolveHeadingOrder(
  page: Page,
  rule: AxeViolationLike,
): Promise<{
  keep: AxeViolationLike["nodes"];
  fail: AxeViolationLike["nodes"];
  touched: boolean;
}> {
  const selectors = rule.nodes.map((node) => selectorOf(node.target));
  const offenders = await page.evaluate((selectors) => {
    const visible = (el: Element): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.closest("[hidden], [aria-hidden='true']")) return false;
      if (getComputedStyle(el).visibility === "hidden") return false;
      for (let node: Element | null = el; node; node = node.parentElement) {
        if (getComputedStyle(node).display === "none") return false;
      }
      return true;
    };
    const headings = Array.from(
      document.querySelectorAll("h1,h2,h3,h4,h5,h6,[role='heading']"),
    ).filter(visible);
    const levelOf = (el: Element): number => {
      const tag = /^h([1-6])$/i.exec(el.tagName)?.[1];
      if (tag && !el.getAttribute("role")) return Number(tag);
      return Number(el.getAttribute("aria-level")) || (tag ? Number(tag) : 2);
    };
    const skipped = new Set<Element>();
    let previous = 0;
    for (const heading of headings) {
      const level = levelOf(heading);
      if (previous > 0 && level > previous + 1) skipped.add(heading);
      previous = level;
    }
    return selectors.map((sel) => {
      if (!sel) return null;
      try {
        const el = document.querySelector(sel);
        return el ? skipped.has(el) : null;
      } catch {
        return null;
      }
    });
  }, selectors);

  const keep: AxeViolationLike["nodes"] = [];
  const fail: AxeViolationLike["nodes"] = [];
  rule.nodes.forEach((node, index) => {
    const skipped = offenders[index];
    if (skipped === true) fail.push(node);
    else if (skipped === null || skipped === undefined) keep.push(node);
  });
  return { keep, fail, touched: false };
}

export async function resolveIncompleteResults(
  page: Page,
  incomplete: ReadonlyArray<AxeViolationLike>,
): Promise<ResolvedIncomplete> {
  const remaining: AxeViolationLike[] = [];
  const confirmed: AxeViolationLike[] = [];
  const deadline = Date.now() + BUDGET_MS;
  const measuredContrast = new Map<string, Record<ContrastRule, Verdict>>();
  let touchedPage = false;

  for (const rule of incomplete) {
    const { id } = rule;
    if (!isContrastRule(id) && id !== "heading-order") {
      remaining.push(rule);
      continue;
    }
    try {
      const { keep, fail, touched } = isContrastRule(id)
        ? await resolveContrast(
            page,
            { ...rule, id },
            deadline,
            measuredContrast,
          )
        : await resolveHeadingOrder(page, rule);
      touchedPage ||= touched;
      console.info(
        `[diag] incomplete ${rule.id}: total=${rule.nodes.length} kept=${keep.length} confirmed=${fail.length} resolved=${rule.nodes.length - keep.length - fail.length}`,
      );
      if (keep.length > 0) remaining.push({ ...rule, nodes: keep });
      if (fail.length > 0) {
        const measured = isContrastRule(id)
          ? "Measured against the rendered background pixels: contrast is below the required ratio."
          : "Heading level skipped in the document outline.";
        confirmed.push({
          ...rule,
          impact: isContrastRule(id) ? "serious" : "moderate",
          nodes: fail.map((node) => ({ ...node, failureSummary: measured })),
        });
      }
    } catch (error) {
      // Resolution is best-effort: axe's own verdict stands.
      if (isContrastRule(id)) touchedPage = true;
      if (process.env.COMPLYLOOP_DEBUG_RESOLVER) {
        console.info(
          `[resolver] ${rule.id} failed: ${String(error).slice(0, 300)}`,
        );
      }
      remaining.push(rule);
    }
  }
  return { incomplete: remaining, confirmed, touchedPage };
}
