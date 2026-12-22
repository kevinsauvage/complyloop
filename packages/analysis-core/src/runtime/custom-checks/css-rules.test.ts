import { describe, expect, it } from "vitest";

import {
  cssColorBackgroundViolation,
  cssHoverRevealViolation,
} from "./css-rules";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

const doc = (style: string, body: string) =>
  `<!doctype html><html lang="en"><head><style>${style}</style></head><body>${body}</body></html>`;

describe("cssHoverRevealViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "pairs a Tailwind named group-hover with its named group-focus twin",
    async () => {
      const style = `.t{opacity:0}.group-hover\\/card\\:opacity-100:is(:where(.group\\/card):hover *){opacity:1}.group-focus-visible\\/card\\:opacity-100:is(:where(.group\\/card):focus-visible *){opacity:1}`;
      await withProbePage(
        doc(
          style,
          `<a class="group/card" href="/">Card<span class="t group-hover/card:opacity-100 group-focus-visible/card:opacity-100">Shop now</span></a>`,
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "does not let an unrelated focus rule excuse a hover reveal",
    async () => {
      await withProbePage(
        doc(
          `.b{opacity:0}.g:hover .b{opacity:1}button:focus-visible{transform:scale(1.02)}`,
          `<div class="g"><button class="b">Add</button></div>`,
        ),
        async (page) => {
          expect((await cssHoverRevealViolation(page))?.id).toBe(
            "css-hover-reveal",
          );
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "accepts a control that reveals itself on its own focus",
    async () => {
      await withProbePage(
        doc(
          `.b{opacity:0}.g:hover .b{opacity:1}.b:focus-visible{opacity:1}.md\\:focus-visible\\:o:focus-visible{opacity:1}.md\\:h\\:o:is(.g:hover *){opacity:1}`,
          `<div class="g"><button class="b">Add</button><button class="b md:h:o md:focus-visible:o">Quick add</button></div>`,
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "ignores a hover-revealed icon that only wraps an aria-hidden glyph but flags a named one",
    async () => {
      const style = `.o{opacity:0}.g:hover .o{opacity:1}`;
      await withProbePage(
        doc(
          style,
          `<button class="g"><span class="sr-only">Open</span><span class="o"><svg aria-hidden="true" width="8" height="8"></svg></span></button>`,
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
      await withProbePage(
        doc(
          style,
          `<div class="g" tabindex="0"><span class="o"><svg role="img" aria-label="Sale" width="8" height="8"></svg></span></div>`,
        ),
        async (page) => {
          expect((await cssHoverRevealViolation(page))?.id).toBe(
            "css-hover-reveal",
          );
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "ignores an empty aria-hidden decorative overlay but flags a revealed label",
    async () => {
      const style = `.o{opacity:0}.g:hover .o{opacity:1}`;
      await withProbePage(
        doc(
          style,
          `<div class="g" tabindex="0"><div class="o" aria-hidden="true"></div></div>`,
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
      await withProbePage(
        doc(
          style,
          `<div class="g" tabindex="0"><span class="o">Shop now</span></div>`,
        ),
        async (page) => {
          expect((await cssHoverRevealViolation(page))?.id).toBe(
            "css-hover-reveal",
          );
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "pairs a Tailwind group-hover class with its group-focus-within twin",
    async () => {
      const body = `<div class="group" tabindex="0">Menu<div class="tip">Tip</div></div>`;
      await withProbePage(
        doc(
          `.tip{opacity:0}.group:hover .group-hover\\:opacity-100{opacity:1}`,
          body.replace('class="tip"', 'class="tip group-hover:opacity-100"'),
        ),
        async (page) => {
          expect((await cssHoverRevealViolation(page))?.id).toBe(
            "css-hover-reveal",
          );
        },
      );
      await withProbePage(
        doc(
          `.tip{opacity:0}.group:hover .group-hover\\:opacity-100{opacity:1}.group:focus-within .group-focus-within\\:opacity-100{opacity:1}`,
          body.replace(
            'class="tip"',
            'class="tip group-hover:opacity-100 group-focus-within:opacity-100"',
          ),
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "ignores an empty zero-size target and a rule inside a non-matching media query",
    async () => {
      await withProbePage(
        doc(
          `.b{width:0;height:0}.a:hover .b{transform:scale(2)}`,
          `<div class="a" tabindex="0"><span class="b"></span></div>`,
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
      await withProbePage(
        doc(
          `.tip{display:none}@media (max-width:1px){.a:hover .tip{display:block}}`,
          `<div class="a" tabindex="0">Menu<div class="tip">Tip</div></div>`,
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "flags a hover-only reveal and accepts a focus-within twin",
    async () => {
      const body = `<div class="a" tabindex="0">Menu<div class="tip">Tip</div></div>`;
      await withProbePage(
        doc(`.tip{display:none}.a:hover .tip{display:block}`, body),
        async (page) => {
          expect((await cssHoverRevealViolation(page))?.id).toBe(
            "css-hover-reveal",
          );
        },
      );
      await withProbePage(
        doc(
          `.tip{display:none}.a:hover .tip{display:block}.a:focus-within .tip{display:block}`,
          body,
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "ignores a hover rule that only restyles the hovered element",
    async () => {
      await withProbePage(
        doc(
          `.x{display:none}.x:hover{opacity:.5}`,
          `<div class="x">Gone</div>`,
        ),
        async (page) => {
          expect(await cssHoverRevealViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});

describe("cssColorBackgroundViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "does not judge a background whose colour is declared on descendants",
    async () => {
      await withProbePage(
        doc(`html{background:#000}p{color:#fff}`, `<p>Text</p>`),
        async (page) => {
          expect(await cssColorBackgroundViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "flags a colour with no background and accepts a pair",
    async () => {
      await withProbePage(doc(`p{color:#333}`, `<p>Text</p>`), async (page) => {
        expect((await cssColorBackgroundViolation(page))?.id).toBe(
          "css-color-background",
        );
      });
      await withProbePage(
        doc(`body{background:#fff;color:#111}p{color:#333}`, `<p>Text</p>`),
        async (page) => {
          expect(await cssColorBackgroundViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "reports the topmost element of a chain, not each descendant",
    async () => {
      await withProbePage(
        doc(`body{color:#333}p{color:#333}`, `<p>Text</p><p>More</p>`),
        async (page) => {
          const violation = await cssColorBackgroundViolation(page);
          expect(violation?.nodes.map((n) => n.target[0])).toEqual([
            "html > body",
          ]);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});

describe("cssColorBackgroundViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags a lone colour, reads an inline pair, and ignores inherit and a non-matching media query",
    async () => {
      await withProbePage(
        doc(`.a{color:#111}`, `<p class="a">Text</p>`),
        async (page) => {
          expect((await cssColorBackgroundViolation(page))?.id).toBe(
            "css-color-background",
          );
        },
      );
      await withProbePage(
        doc(``, `<p style="color:#111;background-color:#fff">Text</p>`),
        async (page) => {
          expect(await cssColorBackgroundViolation(page)).toBeNull();
        },
      );
      await withProbePage(
        doc(
          `.a{color:inherit}.b{background-color:transparent}@media (max-width:1px){.c{color:#111}}`,
          `<p class="a">A</p><p class="b">B</p><p class="c">C</p><p style="color:inherit">D</p>`,
        ),
        async (page) => {
          expect(await cssColorBackgroundViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "abstains when the sheet is too large to scan fully",
    async () => {
      const rules = Array.from(
        { length: 8100 },
        (_, i) => `.r${i}{color:#111;background:#fff}`,
      ).join("");
      await withProbePage(
        doc(`${rules}.a{color:#111}.last{color:#222}`, `<p class="a">Text</p>`),
        async (page) => {
          expect(await cssColorBackgroundViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
