import { describe, expect, it } from "vitest";

import { dirValueViolations } from "./dir-value";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

describe("dirValueViolations", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "fails invalid values and only flags auto",
    async () => {
      await withProbePage(
        `<!doctype html><html lang="fr"><body>
          <p dir="rtl ">a</p><p dir="right">b</p><p dir="auto">c</p><p dir="ltr">d</p>
        </body></html>`,
        async (page) => {
          const violations = await dirValueViolations(page);
          const hard = violations.find((v) => !v.advisory);
          const soft = violations.find((v) => v.advisory);
          expect(hard?.nodes).toHaveLength(2);
          expect(soft?.nodes).toHaveLength(1);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "passes ltr and rtl",
    async () => {
      await withProbePage(
        `<!doctype html><html lang="fr"><body><p dir="rtl">a</p><p dir="ltr">b</p></body></html>`,
        async (page) => {
          expect(await dirValueViolations(page)).toEqual([]);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
