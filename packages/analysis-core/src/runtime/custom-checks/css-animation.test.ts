import { describe, expect, it } from "vitest";

import { gotoForRuntimeAudit } from "../runtime-navigation";
import { cssAnimationViolation } from "./css-animation";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

const doc = (animation: string) => `<!doctype html><html lang="en"><head><style>
  @keyframes spin { to { transform: translateX(40px); } }
  .m { width: 40px; height: 40px; background: red; animation: ${animation}; }
</style></head><body><div class="m" id="m"></div></body></html>`;

describe("cssAnimationViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags an infinite animation and accepts a short one",
    async () => {
      await withProbePage(doc("spin 2s infinite"), async (page) => {
        expect((await cssAnimationViolation(page))?.id).toBe("css-animation");
      });
      await withProbePage(doc("spin 2s 1"), async (page) => {
        expect(await cssAnimationViolation(page)).toBeNull();
      });
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "sees the animation through the audit navigation, which freezes motion afterwards",
    async () => {
      await withProbePage(
        doc("spin 2s infinite"),
        async (page) => {
          const seen: Array<string | undefined> = [];
          await gotoForRuntimeAudit(
            page,
            "https://complyloop-probe.test/",
            async (loaded) => {
              seen.push((await cssAnimationViolation(loaded))?.id);
            },
          );
          expect(seen).toEqual(["css-animation"]);
          expect(await cssAnimationViolation(page)).toBeNull();
        },
        { routable: true },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "ignores a delay when measuring the duration, and sees an animation started after load",
    async () => {
      await withProbePage(doc("spin 1s 5s 1"), async (page) => {
        expect(await cssAnimationViolation(page)).toBeNull();
      });
      await withProbePage(
        `<!doctype html><html lang="en"><head><style>
  @keyframes spin { to { transform: translateX(40px); } }
  .on { width: 40px; height: 40px; background: red; animation: spin 2s infinite; }
</style></head><body><div id="m">x</div><script>
  addEventListener("load", () => setTimeout(() => document.getElementById("m").className = "on", 60));
</script></body></html>`,
        async (page) => {
          const seen: Array<string | undefined> = [];
          await gotoForRuntimeAudit(
            page,
            "https://complyloop-probe.test/",
            async (loaded) => {
              seen.push((await cssAnimationViolation(loaded))?.id);
            },
          );
          expect(seen).toEqual(["css-animation"]);
        },
        { routable: true },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
