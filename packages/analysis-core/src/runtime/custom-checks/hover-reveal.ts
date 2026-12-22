import type { Locator, Page } from "playwright-core";

async function bodyTextLength(page: Page): Promise<number> {
  return page.evaluate(() => document.body.innerText.length);
}

type HoverRevealMeasure = {
  beforeLen: number;
  hoverLen: number;
  focusLen: number;
  afterEscapeLen?: number;
};

export async function measureHoverVsFocusReveal(
  page: Page,
  trigger: Locator,
  options: { waitMs?: number; checkEscape?: boolean } = {},
): Promise<HoverRevealMeasure> {
  const waitMs = options.waitMs ?? 0;
  const beforeLen = await bodyTextLength(page);
  await trigger.hover({ timeout: 800 });
  if (waitMs) await page.waitForTimeout(waitMs);
  const hoverLen = await bodyTextLength(page);

  let afterEscapeLen: number | undefined;
  if (options.checkEscape) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);
    afterEscapeLen = await bodyTextLength(page);
  }

  await trigger.focus();
  if (waitMs) await page.waitForTimeout(waitMs);
  const focusLen = await bodyTextLength(page);
  await page.mouse.move(0, 0);
  return { beforeLen, hoverLen, focusLen, afterEscapeLen };
}
