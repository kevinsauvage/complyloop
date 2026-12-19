import { describe, expect, it } from "vitest";

import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";
import { verticalReflowViolation } from "./vertical-reflow";

registerPlaywrightBrowserTeardown();

const long = "縦書きの文章。".repeat(200);

describe("verticalReflowViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags vertical text that needs vertical scrolling at 256px",
    async () => {
      await withProbePage(
        `<!doctype html><html lang="ja"><body style="margin:0">
          <p style="writing-mode: vertical-rl; height: 600px">${long}</p></body></html>`,
        async (page) => {
          const violation = await verticalReflowViolation(page);
          expect(violation?.id).toBe("vertical-reflow");
          expect(violation?.advisory).toBe(true);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "does nothing on horizontal text",
    async () => {
      await withProbePage(
        `<!doctype html><html lang="en"><body><p>${"word ".repeat(400)}</p></body></html>`,
        async (page) => {
          expect(await verticalReflowViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
