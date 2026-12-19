import { describe, expect, it } from "vitest";

import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./custom-checks/playwright-page";
import { registerPlaywrightBrowserTeardown } from "./custom-checks/playwright-test-teardown";
import { extractReviewPackItems } from "./review-pack";

registerPlaywrightBrowserTeardown();

const html = `<!doctype html><html lang="en"><head><title>Contact us</title>
<style>.gen::before{content:"Required field"}</style></head><body>
<h1>Contact</h1>
<figure><img src="/logo.png" alt="Company logo" width="40" height="40"><figcaption>Our logo</figcaption></figure>
<img src="/x.png" alt="" width="10" height="10" aria-hidden="true">
<iframe title="Map" src="/map" width="100" height="50"></iframe>
<table><caption>Prices</caption><tr><th>Item</th><th>Cost</th></tr><tr><td>A</td><td>1</td></tr></table>
<form><label for="n">Full name</label><input id="n" name="name" required>
<fieldset><legend>Delivery</legend><label><input type="radio" name="d"> Home</label></fieldset>
<button type="submit">Send</button></form>
<p>Click the green button on the right to continue.</p>
<p>Plain sentence about nothing in particular here.</p>
<span class="gen">x</span>
</body></html>`;

describe("extractReviewPackItems", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "extracts what each criterion reviews",
    async () => {
      await withProbePage(
        html,
        async (page) => {
          const fieldsOf = async (
            kind: Parameters<typeof extractReviewPackItems>[1],
          ) =>
            (await extractReviewPackItems(page, kind)).map(
              (item) => item.fields,
            );
          expect(await fieldsOf("images")).toEqual([
            expect.objectContaining({
              alt: "Company logo",
              caption: "Our logo",
            }),
          ]);
          expect(await fieldsOf("frames")).toEqual([
            expect.objectContaining({ title: "Map" }),
          ]);
          expect(await fieldsOf("tables")).toEqual([
            expect.objectContaining({
              caption: "Prices",
              headers: "Item | Cost",
            }),
          ]);
          expect(await fieldsOf("page-title")).toEqual([
            expect.objectContaining({ title: "Contact us", h1: "Contact" }),
          ]);
          expect(await fieldsOf("form-fields")).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ label: "Full name" }),
            ]),
          );
          expect(await fieldsOf("fieldsets")).toEqual([
            expect.objectContaining({ legend: "Delivery" }),
          ]);
          expect(await fieldsOf("buttons")).toEqual([
            expect.objectContaining({ name: "Send" }),
          ]);
          expect(await fieldsOf("sensory-instructions")).toEqual([
            expect.objectContaining({
              text: expect.stringContaining("green button"),
            }),
          ]);
          expect(await fieldsOf("css-content")).toEqual([
            expect.objectContaining({ generatedText: "Required field" }),
          ]);
        },
        { routable: true },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
