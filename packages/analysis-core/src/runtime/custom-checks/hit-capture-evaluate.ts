import type { Locator, Page } from "playwright-core";

import {
  BROWSER_HIT_CAPTURE_SRC,
  type CapturedHit,
  type CaptureHitOptions,
  type HitCaptureHelpers,
  LOAD_HIT_CAPTURE_SRC,
} from "./hit-capture.ts";
import type { CustomViolationNode } from "./types.ts";
import { selectorOf, type SelectorRef } from "./widget-keyboard-utils.ts";

export type CaptureHitFn = (
  el: Element,
  options?: CaptureHitOptions,
) => CapturedHit;

export function toViolationNodes(
  hits: ReadonlyArray<SelectorRef & { html: string }>,
): CustomViolationNode[] {
  return hits.map((hit) => ({ html: hit.html, target: [selectorOf(hit)] }));
}

type EvaluatePayload = {
  bodySrc: string;
  loadSrc: string;
  hitCaptureSrc: string;
  hasArg: boolean;
  arg?: unknown;
};

/** Self-contained: Playwright serializes it. `locator.evaluate` passes the element first; arity tells them apart. */
function runHitCapture<T>(
  elOrPayload: unknown,
  maybePayload?: EvaluatePayload,
): T {
  const payload = (maybePayload ?? elOrPayload) as EvaluatePayload;
  const el = maybePayload ? elOrPayload : undefined;
  const loadHitCapture = new Function(`return (${payload.loadSrc})`)() as (
    src: string,
  ) => HitCaptureHelpers;
  const { captureHit } = loadHitCapture(payload.hitCaptureSrc);
  const run = new Function(`return (${payload.bodySrc})`)() as (
    captureHit: CaptureHitFn,
    ...rest: unknown[]
  ) => T;
  if (el !== undefined) {
    return payload.hasArg
      ? run(captureHit, el, payload.arg)
      : run(captureHit, el);
  }
  return payload.hasArg ? run(captureHit, payload.arg) : run(captureHit);
}

function payloadFor(
  body: { toString(): string },
  hasArg: boolean,
  arg: unknown,
): EvaluatePayload {
  return {
    bodySrc: body.toString(),
    loadSrc: LOAD_HIT_CAPTURE_SRC,
    hitCaptureSrc: BROWSER_HIT_CAPTURE_SRC,
    hasArg,
    arg,
  };
}

export async function pageEvaluateWithHitCapture<T>(
  page: Page,
  body: (captureHit: CaptureHitFn) => T,
): Promise<T>;
export async function pageEvaluateWithHitCapture<T, Arg>(
  page: Page,
  body: (captureHit: CaptureHitFn, arg: Arg) => T,
  arg: Arg,
): Promise<T>;
export async function pageEvaluateWithHitCapture<T, Arg>(
  page: Page,
  body: (captureHit: CaptureHitFn, arg?: Arg) => T,
  ...rest: [] | [Arg]
): Promise<T> {
  const [arg] = rest;
  return page.evaluate(
    runHitCapture as (payload: EvaluatePayload) => T,
    payloadFor(body, rest.length > 0, arg),
  );
}

export async function locatorEvaluateWithHitCapture<T>(
  locator: Locator,
  body: (captureHit: CaptureHitFn, el: Element) => T,
): Promise<T>;
export async function locatorEvaluateWithHitCapture<T, Arg>(
  locator: Locator,
  body: (captureHit: CaptureHitFn, el: Element, arg: Arg) => T,
  arg: Arg,
): Promise<T>;
export async function locatorEvaluateWithHitCapture<T, Arg>(
  locator: Locator,
  body: (captureHit: CaptureHitFn, el: Element, arg?: Arg) => T,
  ...rest: [] | [Arg]
): Promise<T> {
  const [arg] = rest;
  return locator.evaluate(
    runHitCapture as (el: Element, payload: EvaluatePayload) => T,
    payloadFor(body, rest.length > 0, arg),
  );
}
