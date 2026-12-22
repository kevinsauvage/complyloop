import { htmlSnippet } from "../dom-location.ts";
import {
  accessibleNameOf,
  buildCssSelector,
  describeObscurer,
  escapeAttr,
  roleLabel,
} from "./dom-hit-rich.ts";
import {
  isKeyboardFocusable,
  type SelectorRef,
  selectorRef,
} from "./widget-keyboard-utils.ts";

export type CaptureHitOptions = {
  obscuredAt?: { x: number; y: number; corner: string };
};

export type CapturedHit = SelectorRef & {
  html: string;
  selector: string;
  accessibleName: string;
  elementLabel: string;
  context?: string;
};

export function captureHit(
  el: Element,
  options?: CaptureHitOptions,
): CapturedHit {
  const ref = selectorRef(el);
  const htmlEl = el as HTMLElement;
  const selector = buildCssSelector(el);
  const accessibleName =
    el instanceof HTMLElement ? accessibleNameOf(htmlEl) : "";
  const computedRole =
    el instanceof HTMLElement ? roleLabel(htmlEl) : el.tagName.toLowerCase();
  const elementLabel = accessibleName
    ? `${computedRole} “${accessibleName}”`
    : `${computedRole} (${selector})`;
  const context = options?.obscuredAt
    ? describeObscurer(
        el,
        options.obscuredAt.x,
        options.obscuredAt.y,
        options.obscuredAt.corner,
      )
    : undefined;

  return {
    html: htmlSnippet(el.outerHTML || ""),
    id: ref.id,
    role: ref.role,
    tagName: ref.tagName,
    selector,
    accessibleName,
    elementLabel,
    context,
  };
}

export type HitCaptureHelpers = {
  captureHit: (el: Element, options?: CaptureHitOptions) => CapturedHit;
  htmlSnippet: (html: string) => string;
  selectorRef: (el: Element) => SelectorRef;
};

/** The one `new Function` reconstitution: do not copy it into checks. */
export function loadHitCapture(hitCaptureSrc: string): HitCaptureHelpers {
  return new Function(`return (${hitCaptureSrc})`)() as HitCaptureHelpers;
}

export const LOAD_HIT_CAPTURE_SRC = loadHitCapture.toString();

/**
 * Never embed `captureHit.toString()`: Vite SSR rewrites its body to imports missing in the page.
 * Each helper is assigned, not a bare statement: the bundler inlines anonymous functions.
 */
export const BROWSER_HIT_CAPTURE_SRC = `(function hitCaptureSource() {
  const htmlSnippet = (${htmlSnippet.toString()});
  const selectorRef = (${selectorRef.toString()});
  const escapeAttr = (${escapeAttr.toString()});
  const roleLabel = (${roleLabel.toString()});
  const accessibleNameOf = (${accessibleNameOf.toString()});
  const buildCssSelector = (${buildCssSelector.toString()});
  const describeObscurer = (${describeObscurer.toString()});
  function captureHit(el, options) {
    var ref = selectorRef(el);
    var selector = buildCssSelector(el);
    var accessibleName = el instanceof HTMLElement ? accessibleNameOf(el) : "";
    var computedRole = el instanceof HTMLElement ? roleLabel(el) : el.tagName.toLowerCase();
    var elementLabel = accessibleName
      ? computedRole + " “" + accessibleName + "”"
      : computedRole + " (" + selector + ")";
    var context = options && options.obscuredAt
      ? describeObscurer(
          el,
          options.obscuredAt.x,
          options.obscuredAt.y,
          options.obscuredAt.corner
        )
      : undefined;
    return {
      html: htmlSnippet(el.outerHTML || ""),
      id: ref.id,
      role: ref.role,
      tagName: ref.tagName,
      selector: selector,
      accessibleName: accessibleName,
      elementLabel: elementLabel,
      context: context
    };
  }
  return { captureHit: captureHit, htmlSnippet: htmlSnippet, selectorRef: selectorRef };
})()`;

export const BROWSER_KEYBOARD_HELPERS = `(function helperSource() {
  const hit = (${BROWSER_HIT_CAPTURE_SRC});
  const isKeyboardFocusable = (${isKeyboardFocusable.toString()});
  return { captureHit: hit.captureHit, isKeyboardFocusable };
})()`;
