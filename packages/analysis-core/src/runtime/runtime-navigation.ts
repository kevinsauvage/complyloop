import type { Page } from "playwright-core";

import { PublicError } from "../contract/public-error.ts";

export const RUNTIME_GOTO_TIMEOUT_MS = 30_000;

/** Not `networkidle`: SPAs with analytics or HMR never reach it. */
export const RUNTIME_POST_DOM_SETTLE_MS = 250;
const RUNTIME_PRE_PROBE_LOAD_MS = 5_000;

export const RUNTIME_AUDIT_MOTION_FREEZE_CSS = `*, *::before, *::after {
  animation: none !important;
  transition: none !important;
}`;

function normalizePathname(pathname: string): string {
  if (pathname === "/") return "/";
  return pathname.replace(/\/+$/, "");
}

/** Origin + pathname must match; query/hash drift is ignored. */
export function runtimePageMatchesAuditedUrl(
  loadedUrl: string,
  auditedUrl: string,
): boolean {
  try {
    const loaded = new URL(loadedUrl);
    const audited = new URL(auditedUrl);
    return (
      loaded.origin === audited.origin &&
      normalizePathname(loaded.pathname) === normalizePathname(audited.pathname)
    );
  } catch {
    return false;
  }
}

/** `beforeMotionFreeze` is the only moment a probe still sees animations; it must not throw. */
export async function gotoForRuntimeAudit(
  page: Page,
  url: string,
  beforeMotionFreeze?: (page: Page) => Promise<void>,
): Promise<void> {
  const response = await page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: RUNTIME_GOTO_TIMEOUT_MS,
  });
  if (beforeMotionFreeze) {
    // Animations started by hydration or fonts only exist after the page settles.
    await page
      .waitForLoadState("load", { timeout: RUNTIME_PRE_PROBE_LOAD_MS })
      .catch(() => undefined);
    await page
      .evaluate(async () => {
        if (document.fonts?.ready) await document.fonts.ready;
      })
      .catch(() => undefined);
    await page.waitForTimeout(RUNTIME_POST_DOM_SETTLE_MS);
    await beforeMotionFreeze(page);
  }
  // Without frozen motion, axe sees different contrast nodes every run. Best-effort: CSP can block
  // the style tag, which costs determinism, never evidence.
  try {
    await page.addStyleTag({ content: RUNTIME_AUDIT_MOTION_FREEZE_CSS });
  } catch {}
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  });
  await page.waitForTimeout(RUNTIME_POST_DOM_SETTLE_MS);
  const status = response?.status() ?? 0;
  if (status < 200 || status >= 300) {
    throw new PublicError(
      `Live page returned HTTP ${status || "no response"}.`,
    );
  }
  if (!runtimePageMatchesAuditedUrl(page.url(), url)) {
    throw new PublicError(
      "Live page redirected away from the audited URL (often a sign-in or deployment protection).",
    );
  }
  const hasDocument = await page.evaluate(() => {
    const root = document.documentElement;
    return Boolean(root?.innerHTML.trim());
  });
  if (!hasDocument) {
    throw new PublicError("Live page did not render a document.");
  }
}
