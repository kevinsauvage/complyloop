import { describe, expect, it } from "vitest";

import {
  contrastRatio,
  nonTextContrastViolation,
  relativeLuminance,
} from "./non-text-contrast";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

describe("contrastRatio", () => {
  it("returns 21:1 for black on white", () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 0);
  });

  it("is symmetric", () => {
    const a: [number, number, number] = [120, 120, 120];
    const b: [number, number, number] = [200, 200, 200];
    expect(contrastRatio(a, b)).toBeCloseTo(contrastRatio(b, a), 5);
  });
});

describe("relativeLuminance", () => {
  it("ranks white higher than black", () => {
    expect(relativeLuminance([255, 255, 255])).toBeGreaterThan(
      relativeLuminance([0, 0, 0]),
    );
  });
});

describe("nonTextContrastViolation interactive states", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags a control whose hover border drops below 3:1",
    async () => {
      const { violation } = await withProbePage(
        `
        <!doctype html><html lang="en"><head><style>
          .ok { border: 2px solid #000; background: #fff; width: 40px; height: 40px; }
          .ok:hover { border-color: #eee; }
        </style></head><body>
          <button class="ok" aria-label="Save"></button>
        </body></html>
      `,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation?.id).toBe("non-text-contrast");
      expect(
        violation?.nodes.some((n) => n.failureSummary?.includes("hover")),
      ).toBe(true);
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "flags a selected control whose chrome drops below 3:1",
    async () => {
      const { violation } = await withProbePage(
        `
        <!doctype html><html lang="en"><head><style>
          [aria-pressed="false"] { border: 2px solid #000; background: #fff; width: 40px; height: 40px; }
          [aria-pressed="true"] { border: 2px solid #eee; background: #fff; width: 40px; height: 40px; }
        </style></head><body>
          <button aria-pressed="true" aria-label="On"></button>
        </body></html>
      `,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation?.id).toBe("non-text-contrast");
      expect(
        violation?.nodes.some((n) => n.failureSummary?.includes("selected")),
      ).toBe(true);
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "does not fail a quiet border when visible text identifies the control",
    async () => {
      const { violation } = await withProbePage(
        `
        <!doctype html><html lang="en"><body style="background:#09090b">
          <a href="#x" style="display:inline-block;padding:8px 16px;color:#e4e4e7;border:1px solid #3f3f46">Read more</a>
        </body></html>
      `,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation).toBeNull();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "does not fail a quiet border around an icon-only control",
    async () => {
      const { violation } = await withProbePage(
        `
        <!doctype html><html lang="en"><body style="background:#09090b">
          <button aria-label="Next" style="width:44px;height:44px;color:#e4e4e7;border:1px solid #3f3f46">
            <svg width="20" height="20" viewBox="0 0 20 20"><path d="M5 5l10 5-10 5z" fill="currentColor"/></svg>
          </button>
        </body></html>
      `,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation).toBeNull();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "still fails when the identifying text is itself below 3:1",
    async () => {
      const { violation } = await withProbePage(
        `
        <!doctype html><html lang="en"><body style="background:#fff">
          <button style="color:#eee;border:2px solid #eee;background:#fff">Hidden label</button>
        </body></html>
      `,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation?.id).toBe("non-text-contrast");
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "ignores controls that are not rendered at this viewport",
    async () => {
      const { violation } = await withProbePage(
        `
        <!doctype html><html lang="en"><body style="background:#fff">
          <button aria-label="Menu" style="display:none;width:44px;height:44px;border:1px solid #eee"></button>
        </body></html>
      `,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation).toBeNull();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "measures a translucent field fill against what is behind it, not as a solid",
    async () => {
      // A 30% black fill on white composites to ~#b3b3b3: a #555 border is
      // ~4.4:1 against it. Measured as a solid #000 fill (the old reading), the
      // same border would be ~2.8:1 and wrongly fail.
      const { violation } = await withProbePage(
        `
        <!doctype html><html lang="en"><body style="background:#fff">
          <input aria-label="Email" style="width:200px;height:44px;border:2px solid #555;background:rgba(0,0,0,0.3)" />
        </body></html>
      `,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation).toBeNull();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "does not fail disabled chrome (WCAG 1.4.11 inactive exception)",
    async () => {
      const { violation } = await withProbePage(
        `
        <!doctype html><html lang="en"><body>
          <button disabled style="border:2px solid #eee;background:#fff">Off</button>
        </body></html>
      `,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation).toBeNull();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});

describe("nonTextContrastViolation boundaries", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "accepts an edge that shows against the fill or the page, and only that",
    async () => {
      const button = (id: string, style: string) =>
        `<button id="${id}" aria-label="${id}" style="width:40px;height:40px;${style}"></button>`;
      const { violation } = await withProbePage(
        `<!doctype html><html lang="en"><body style="background:#fff">
          ${button("dark-on-dark", "background:#111;border:2px solid #222")}
          ${button("white-fill", "background:#fff;border:2px solid #000")}
          ${button("page-coloured-border", "background:#111;border:2px solid #fff")}
          ${button("pale", "background:#fff;border:2px solid #ddd")}
        </body></html>`,
        (page) => nonTextContrastViolation(page),
      );
      expect(violation?.nodes.map((node) => node.target[0])).toEqual([
        "#pale",
        "#pale",
      ]);
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "hovers every kind of control, and says untested for one it cannot reach",
    async () => {
      const buttons = Array.from(
        { length: 30 },
        (_, i) => `<button class="b${i}" aria-label="b${i}"></button>`,
      ).join("");
      const page = (extra: string) =>
        `<!doctype html><body style="background:#fff"><style>
          button { width:40px; height:40px; background:#fff; border:2px solid #000 }
          ${extra}</style>${buttons}</body>`;
      const late = await withProbePage(
        page(".b29:hover { border-color:#eee }"),
        nonTextContrastViolation,
      );
      expect(late.violation?.nodes.map((node) => node.failureSummary)).toEqual([
        expect.stringContaining("hover"),
      ]);
      const covered = await withProbePage(
        `<!doctype html><body style="background:#fff">
          <a href="#main" style="position:absolute;left:-999px">Skip</a>
          <button aria-label="x" style="width:40px;height:40px;background:#fff;border:2px solid #000"></button>
          <div style="position:fixed;inset:0"></div></body>`,
        nonTextContrastViolation,
      );
      expect(covered).toEqual({ violation: null, untested: true });
      const skipLink = await withProbePage(
        '<!doctype html><body><a href="#main" style="position:absolute;left:-999px">Skip</a></body>',
        nonTextContrastViolation,
      );
      expect(skipLink).toEqual({ violation: null, untested: false });
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
