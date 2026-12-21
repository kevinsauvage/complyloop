import { afterAll } from "vitest";

import { closeSharedBrowser } from "./playwright-page";

/** Kept out of `playwright-page.ts` so shipped code never imports `vitest`. */
export function registerPlaywrightBrowserTeardown(): void {
  afterAll(async () => {
    await closeSharedBrowser();
  });
}
