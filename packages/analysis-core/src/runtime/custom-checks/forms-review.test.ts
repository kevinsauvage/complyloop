import { describe, expect, it } from "vitest";

import {
  formatHintViolation,
  labelPositionViolation,
  requiredFieldMarkerViolation,
} from "./forms-review";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

const page = (body: string) =>
  `<!doctype html><html lang="en"><body>${body}</body></html>`;

describe("forms review probes", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "required-field-marker flags a bare label and accepts a marker or legend",
    async () => {
      await withProbePage(
        page(`<form><label for="a">Name</label><input id="a" required></form>`),
        async (p) => {
          expect((await requiredFieldMarkerViolation(p))?.id).toBe(
            "required-field-marker",
          );
        },
      );
      await withProbePage(
        page(
          `<form><label for="a">Name *</label><input id="a" required></form>`,
        ),
        async (p) => {
          expect(await requiredFieldMarkerViolation(p)).toBeNull();
        },
      );
      await withProbePage(
        page(
          `<form><p>Tous les champs sont obligatoires.</p><label for="a">Nom</label><input id="a" required></form>`,
        ),
        async (p) => {
          expect(await requiredFieldMarkerViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "format-hint flags a pattern with no hint and accepts one",
    async () => {
      await withProbePage(
        page(`<label for="c">Code</label><input id="c" pattern="[A-Z]+">`),
        async (p) => {
          expect((await formatHintViolation(p))?.id).toBe("format-hint");
        },
      );
      await withProbePage(
        page(
          `<label for="c">Code (ex. ABC)</label><input id="c" pattern="[A-Z]+">`,
        ),
        async (p) => {
          expect(await formatHintViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "label-position flags a far label and accepts adjacent ones",
    async () => {
      await withProbePage(
        page(
          `<label for="a" style="position:absolute;left:600px;top:300px">Name</label>
           <input id="a" style="position:absolute;left:10px;top:10px">`,
        ),
        async (p) => {
          expect((await labelPositionViolation(p))?.id).toBe("label-position");
        },
      );
      await withProbePage(
        page(
          `<label for="a">Name</label><input id="a"><br>
           <input type="checkbox" id="b"><label for="b">Agree</label>`,
        ),
        async (p) => {
          expect(await labelPositionViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "label-position ignores a native control hidden behind a styled one",
    async () => {
      await withProbePage(
        page(
          `<style>.t{position:absolute;opacity:0;width:40px;height:20px}</style><label for="c" style="display:block">Menu</label><input id="c" type="checkbox" class="t" style="top:40px;left:0">`,
        ),
        async (p) => {
          expect(await labelPositionViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "label-position ignores a visually hidden label",
    async () => {
      await withProbePage(
        page(
          `<input id="q" type="text" style="margin-top:40px"><label for="q" style="position:absolute;width:1px;height:1px;overflow:hidden;top:200px">Search</label>`,
        ),
        async (p) => {
          expect(await labelPositionViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "label-position covers rtl, select, textarea, a late checkbox label, a wrapped label and vertical text",
    async () => {
      await withProbePage(
        page(
          `<div dir="rtl"><label for="a">Nom</label><input id="a"></div>
           <label for="s">Pays</label><select id="s"><option>FR</option></select><br>
           <label for="t">Note</label><textarea id="t"></textarea><br>
           <label>Wrapped <input type="checkbox"></label>`,
        ),
        async (p) => {
          expect(await labelPositionViolation(p)).toBeNull();
        },
      );
      await withProbePage(
        page(
          `<label for="b">Agree</label><input type="checkbox" id="b" style="margin-left:300px">`,
        ),
        async (p) => {
          expect((await labelPositionViolation(p))?.id).toBe("label-position");
        },
      );
      await withProbePage(
        page(
          `<label for="a" style="position:absolute;left:600px;top:300px;opacity:0">Name</label><input id="a">
           <label for="v" style="writing-mode:vertical-rl;position:absolute;left:500px;top:300px">V</label><input id="v">`,
        ),
        async (p) => {
          expect(await labelPositionViolation(p)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
