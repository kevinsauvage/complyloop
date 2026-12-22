import { describe, expect, it } from "vitest";

import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";
import { widgetKeyboardViolations } from "./widget-keyboard";
import { isKeyboardFocusable } from "./widget-keyboard-utils";

registerPlaywrightBrowserTeardown();

describe("isKeyboardFocusable", () => {
  it("accepts native interactive elements", () => {
    expect(isKeyboardFocusable(document.createElement("button"))).toBe(true);
    expect(isKeyboardFocusable(document.createElement("a"))).toBe(false);
    const link = document.createElement("a");
    link.href = "/x";
    expect(isKeyboardFocusable(link)).toBe(true);
  });

  it("accepts non-native elements with tabindex >= 0", () => {
    const div = document.createElement("div");
    div.setAttribute("tabindex", "0");
    expect(isKeyboardFocusable(div)).toBe(true);
  });

  it("rejects tabindex -1 and hidden inputs", () => {
    const div = document.createElement("div");
    div.setAttribute("tabindex", "-1");
    expect(isKeyboardFocusable(div)).toBe(false);

    const button = document.createElement("button");
    button.setAttribute("tabindex", "-1");
    expect(isKeyboardFocusable(button)).toBe(false);

    const hidden = document.createElement("input");
    hidden.type = "hidden";
    expect(isKeyboardFocusable(hidden)).toBe(false);
  });
});

describe("widgetKeyboardViolations", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags a tablist with no focusable tab",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <div role="tablist">
            <div role="tab" tabindex="-1">One</div>
            <div role="tab" tabindex="-1">Two</div>
          </div>
        </body></html>
      `,
        async (page) => {
          const violations = await widgetKeyboardViolations(page);
          expect(violations.some((v) => v.id === "tabs-keyboard")).toBe(true);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "passes a tablist with a focusable tab",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <div role="tablist">
            <button role="tab" aria-selected="true">One</button>
            <button role="tab" tabindex="-1">Two</button>
          </div>
        </body></html>
      `,
        async (page) => {
          const violations = await widgetKeyboardViolations(page);
          expect(violations.some((v) => v.id === "tabs-keyboard")).toBe(false);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "flags a non-focusable aria-expanded toggle",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <div aria-expanded="false" aria-controls="p" style="display:inline-block;background:#eee;">Toggle</div>
          <div id="p">Panel</div>
        </body></html>
      `,
        async (page) => {
          const violations = await widgetKeyboardViolations(page);
          expect(violations.some((v) => v.id === "disclosure-keyboard")).toBe(
            true,
          );
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "passes a button aria-expanded toggle",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <button aria-expanded="false" aria-controls="p">Toggle</button>
          <div id="p">Panel</div>
        </body></html>
      `,
        async (page) => {
          const violations = await widgetKeyboardViolations(page);
          expect(violations.some((v) => v.id === "disclosure-keyboard")).toBe(
            false,
          );
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "flags a non-focusable menu item",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <div role="menu">
            <div role="menuitem">New</div>
            <div role="menuitem">Open</div>
          </div>
        </body></html>
      `,
        async (page) => {
          const violations = await widgetKeyboardViolations(page);
          expect(violations.some((v) => v.id === "menu-keyboard")).toBe(true);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "accepts menus whose items are moved to with arrow keys",
    async () => {
      const menus = [
        '<button role="menuitem" tabindex="0">A</button><button role="menuitem" tabindex="-1">B</button>',
        '<div role="menuitem" tabindex="-1">A</div><div role="menuitem" tabindex="-1">B</div>',
      ].map((items) => `<div role="menu">${items}</div>`);
      menus.push(
        '<div role="menu" tabindex="0" aria-activedescendant="a"><div role="menuitem" id="a">A</div></div>',
      );
      for (const menu of menus) {
        await withProbePage(
          `<!doctype html><body>${menu}</body>`,
          async (page) => {
            expect(await widgetKeyboardViolations(page)).toEqual([]);
          },
        );
      }
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "reports each unreachable menu under its own selector",
    async () => {
      const menu = '<div role="menu"><div role="menuitem">A</div></div>';
      await withProbePage(
        `<!doctype html><body>${menu}${menu}</body>`,
        async (page) => {
          const nodes = (await widgetKeyboardViolations(page))[0]?.nodes ?? [];
          expect(new Set(nodes.map((node) => node.target[0])).size).toBe(2);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
