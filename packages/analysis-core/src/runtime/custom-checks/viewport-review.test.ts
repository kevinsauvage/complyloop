import { describe, expect, it } from "vitest";

import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";
import {
  orientationContentViolation,
  textZoomViolation,
} from "./viewport-review";

registerPlaywrightBrowserTeardown();

const doc = (style: string, body: string) =>
  `<!doctype html><html lang="en"><head><style>${style}</style></head><body>${body}</body></html>`;

describe("orientationContentViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags content hidden in one orientation and ignores pages without orientation rules",
    async () => {
      const body = `<p>Always shown</p><nav><a href="/a">Alpha link</a><a href="/b">Beta link</a><a href="/c">Gamma link</a></nav>`;
      await withProbePage(
        doc(`@media (orientation: portrait) { nav { display: none } }`, body),
        async (page) => {
          expect((await orientationContentViolation(page))?.id).toBe(
            "orientation-content",
          );
        },
      );
      await withProbePage(
        doc(`@media (max-width: 500px) { nav { display: none } }`, body),
        async (page) => {
          expect(await orientationContentViolation(page)).toBeNull();
        },
      );
      await withProbePage(
        doc(`@media (orientation: portrait) { p { color: red } }`, body),
        async (page) => {
          expect(await orientationContentViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});

describe("textZoomViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "ignores text-overflow ellipsis without hidden overflow and reports the original snippet",
    async () => {
      await withProbePage(
        doc(
          `a{display:block;width:70px;white-space:nowrap;text-overflow:ellipsis;font-size:16px}`,
          `<a href="/">Home</a>`,
        ),
        async (page) => {
          expect(await textZoomViolation(page)).toBeNull();
        },
      );
      await withProbePage(
        doc(
          `p{width:70px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:16px}`,
          `<p>Home</p>`,
        ),
        async (page) => {
          const violation = await textZoomViolation(page);
          expect(violation?.id).toBe("text-zoom");
          expect(violation?.nodes[0]?.html).not.toContain("!important");
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "flags a fixed-height clipped box and accepts a fluid one",
    async () => {
      const text = "Short text";
      await withProbePage(
        doc(
          `p{height:24px;width:200px;overflow:hidden;font-size:16px}`,
          `<p>${text}</p>`,
        ),
        async (page) => {
          expect((await textZoomViolation(page))?.id).toBe("text-zoom");
        },
      );
      await withProbePage(
        doc(`p{width:200px;font-size:16px}`, `<p>${text}</p>`),
        async (page) => {
          expect(await textZoomViolation(page)).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
