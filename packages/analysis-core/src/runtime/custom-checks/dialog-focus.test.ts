import { describe, expect, it } from "vitest";

import { dialogFocusViolations } from "./dialog-focus";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

describe("dialogFocusViolations", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags a modal that leaves focus on the page behind it",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <button id="open">Open</button>
          <div id="d" role="dialog" aria-modal="true">
            <button id="inside">Inside</button>
          </div>
        </body></html>
      `,
        async (page) => {
          const violations = await dialogFocusViolations(page);
          expect(violations.some((v) => v.id === "dialog-keyboard")).toBe(true);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "accepts a native modal, a cookie banner, and a custom modal that holds focus",
    async () => {
      const dialogs = [
        '<dialog id="d"><button>In</button></dialog><script>d.showModal()</script>',
        '<div role="dialog" aria-label="Cookies"><button>OK</button></div>',
        '<div role="dialog" aria-modal="true"><button>In</button></div><script>out.inert = true</script>',
      ];
      for (const dialog of dialogs) {
        await withProbePage(
          `<!doctype html><body><button id="out">Out</button>${dialog}</body>`,
          async (page) => {
            expect(await dialogFocusViolations(page)).toEqual([]);
          },
        );
      }
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "asks for a review when Tab reaches nothing",
    async () => {
      const violations = await withProbePage(
        '<!doctype html><body><div role="dialog" aria-modal="true"><p>Text only</p></div></body>',
        dialogFocusViolations,
      );
      expect(violations).toMatchObject([
        { id: "dialog-keyboard", advisory: true },
      ]);
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
