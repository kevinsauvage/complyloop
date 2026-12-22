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
          expect(await fieldsOf("table-titles")).toEqual([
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

  it.skipIf(!chromiumExecutableAvailable())(
    "leaves out elements without the thing under review",
    async () => {
      const mixed = `<!doctype html><html lang="en"><head><title>Shop</title>
<style>a{text-decoration:none;color:rgb(200,0,0)} body{color:rgb(0,0,0)}
.pic::before{content:url("/icon-large.png")} .txt::before{content:"New arrival"}
.gone{display:none} .gone::before{content:"Hidden words"}</style></head><body>
<img src="/a.png" alt="Ring" width="20" height="20">
<img src="/b.png" width="20" height="20">
<img src="/c.png" alt="Sales chart" aria-describedby="d1" width="20" height="20"><p id="d1">Sales rose from 10 to 40.</p>
<figure><img src="/d.png" alt="Map" width="20" height="20"><a href="#d2">Detailed description</a></figure><p id="d2">The shop is north of the station.</p>
<figure><img src="/e.png" alt="Plan" width="20" height="20"><a href="/plan%E0">Plan description</a></figure>
<iframe src="/x" width="50" height="50"></iframe>
<table><tr><th>No title</th></tr></table>
<table><caption>Sizes</caption><tr><th>Size</th></tr></table>
<table summary="Rows are sizes"><tr><th>Size</th></tr></table>
<input name="nolabel"><input name="t" title="Search the shop">
<div role="group" aria-label="Carousel"><button>Next slide</button></div>
<div role="group" aria-label="Size"><button role="radio" aria-checked="true">M</button></div>
<button></button><button><img src="/s.png" alt="Search" width="10" height="10"></button>
<canvas width="20" height="20"></canvas><canvas width="20" height="20" aria-label="Chart"></canvas>
<ul><li><a href="/m">Menu entry</a></li></ul>
<p>Read our <a href="/r">returns policy</a> before ordering.</p>
<i class="pic">x</i><i class="txt">x</i><i class="gone">x</i>
</body></html>`;
      await withProbePage(
        mixed,
        async (page) => {
          const pick = async (
            kind: Parameters<typeof extractReviewPackItems>[1],
            field: string,
          ) =>
            (await extractReviewPackItems(page, kind)).map(
              (item) => item.fields[field],
            );
          expect(await pick("images", "alt")).toEqual([
            "Ring",
            "Sales chart",
            "Map",
            "Plan",
            "Search",
          ]);
          expect(await pick("image-descriptions", "description")).toEqual([
            "Sales rose from 10 to 40.",
            "The shop is north of the station.",
            "(on another page, not captured)",
          ]);
          expect(await pick("frames", "title")).toEqual([]);
          expect(await pick("table-titles", "caption")).toEqual(["Sizes"]);
          expect(await pick("table-summaries", "summary")).toEqual([
            "Rows are sizes",
          ]);
          expect(await pick("form-fields", "label")).toEqual([
            "Search the shop",
          ]);
          expect(await pick("fieldsets", "legend")).toEqual(["Size"]);
          expect(await pick("buttons", "name")).toEqual([
            "Next slide",
            "M",
            "Search",
          ]);
          expect(await pick("nontemporal-media", "name")).toEqual(["Chart"]);
          expect(await pick("css-content", "generatedText")).toEqual([
            "New arrival",
          ]);
          expect(await pick("colour-cues", "context")).toEqual([
            "Read our returns policy before ordering.",
          ]);
        },
        { routable: true },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
