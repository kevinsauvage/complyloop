import { describe, expect, it } from "vitest";

import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";
import {
  fakeListViolation,
  tableHeaderCellsViolation,
} from "./structure-review";

registerPlaywrightBrowserTeardown();

const page = (body: string) =>
  `<!doctype html><html lang="en"><body>${body}</body></html>`;

describe("tableHeaderCellsViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags a bold first row of td and accepts th",
    async () => {
      await withProbePage(
        page(
          `<table><tr><td><b>Name</b></td><td><b>Age</b></td></tr><tr><td>A</td><td>1</td></tr></table>`,
        ),
        async (p) => {
          expect((await tableHeaderCellsViolation(p))?.id).toBe(
            "table-header-cells",
          );
        },
      );
      await withProbePage(
        page(
          `<table><tr><th>Name</th><th>Age</th></tr><tr><td>A</td><td>1</td></tr></table>`,
        ),
        async (p) => {
          expect(await tableHeaderCellsViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});

describe("fakeListViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags bullet lines outside a list and accepts ul",
    async () => {
      await withProbePage(
        page(`<p>• apples<br>• pears<br>• plums</p>`),
        async (p) => {
          expect((await fakeListViolation(p))?.id).toBe("fake-list");
        },
      );
      await withProbePage(
        page(
          `<ul><li>apples</li><li>pears</li></ul><p>Plain text. 2024 was fine.</p>`,
        ),
        async (p) => {
          expect(await fakeListViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
