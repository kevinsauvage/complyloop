import { describe, expect, it } from "vitest";

import {
  langMismatchViolation,
  langPartsMismatchViolation,
} from "./language-review";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

const french =
  "Bonjour, nous sommes heureux de vous accueillir sur notre site pour découvrir nos services.";
const english =
  "Hello, we are happy to welcome you to our website to discover everything we offer today.";

describe("language review probes", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags a wrong page language and accepts a right one",
    async () => {
      await withProbePage(
        `<!doctype html><html lang="en"><body><p>${french}</p></body></html>`,
        async (page) => {
          expect((await langMismatchViolation(page))?.id).toBe("lang-mismatch");
        },
      );
      await withProbePage(
        `<!doctype html><html lang="fr"><body><p>${french}</p></body></html>`,
        async (page) => {
          expect(await langMismatchViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "flags a passage whose lang does not match its text",
    async () => {
      await withProbePage(
        `<!doctype html><html lang="fr"><body><p>${french}</p><blockquote lang="fr">${english}</blockquote></body></html>`,
        async (page) => {
          expect((await langPartsMismatchViolation(page))?.id).toBe(
            "lang-parts-mismatch",
          );
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
