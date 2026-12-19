import { describe, expect, it } from "vitest";

import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";
import { tableHeaderOrientationViolation } from "./table-header-orientation";

registerPlaywrightBrowserTeardown();

const page = (body: string) =>
  `<!doctype html><html lang="fr"><body>${body}</body></html>`;

describe("tableHeaderOrientationViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags a row header in the header row and a column header beside data",
    async () => {
      await withProbePage(
        page(`<table>
          <thead><tr><th scope="row">A</th><th scope="col">B</th></tr></thead>
          <tbody><tr><th scope="col">C</th><td>1</td></tr></tbody></table>`),
        async (p) => {
          const violation = await tableHeaderOrientationViolation(p);
          expect(violation?.id).toBe("table-headers");
          expect(violation?.nodes).toHaveLength(2);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "passes matching orientation and skips merged-cell tables",
    async () => {
      await withProbePage(
        page(`<table>
          <thead><tr><th scope="col">A</th><th scope="col">B</th></tr></thead>
          <tbody><tr><th scope="row">C</th><td>1</td></tr></tbody></table>
          <table><tr><th colspan="2" scope="row">x</th></tr></table>`),
        async (p) => {
          expect(await tableHeaderOrientationViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
