import { describe, expect, it } from "vitest";

import { mediaKeyboardViolation } from "./media-keyboard";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

const TINY_WAV =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAAAAA==";

registerPlaywrightBrowserTeardown();

describe("mediaKeyboardViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "flags media controls that cannot receive keyboard focus",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <audio controls tabindex="-1" src="${TINY_WAV}"></audio>
        </body></html>
      `,
        async (page) => {
          await page.waitForFunction(() => {
            const media = document.querySelector("audio");
            return media instanceof HTMLMediaElement && media.readyState >= 1;
          });
          const { violation } = await mediaKeyboardViolation(page);
          expect(violation?.id).toBe("media-keyboard");
          const node = violation!.nodes[0]!;
          expect(node.target).toEqual(["html > body > audio"]);
          expect(node.html).toMatch(/^<audio /);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "accepts native audio controls and leaves them as they were",
    async () => {
      const wav = Buffer.alloc(44 + 8000, 128);
      wav.write("RIFF", 0);
      wav.writeUInt32LE(36 + 8000, 4);
      wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(8000, 28);
      wav.writeUInt16LE(1, 32);
      wav.writeUInt16LE(8, 34);
      wav.write("data", 36);
      wav.writeUInt32LE(8000, 40);
      await withProbePage(
        `<!doctype html><body><audio controls preload="auto" src="data:audio/wav;base64,${wav.toString("base64")}"></audio></body>`,
        async (page) => {
          await page.waitForFunction(
            () => (document.querySelector("audio")?.readyState ?? 0) >= 1,
          );
          expect(await mediaKeyboardViolation(page)).toEqual({
            violation: null,
            untested: false,
          });
          expect(
            await page.evaluate(() => {
              const audio = document.querySelector("audio");
              return [audio?.paused, audio?.muted];
            }),
          ).toEqual([true, false]);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "says untested for a player that cannot load, and still checks the ones after it",
    async () => {
      const broken =
        '<audio controls src="data:audio/wav;base64,AAAA"></audio>';
      expect(
        await withProbePage(
          `<!doctype html><body>${broken}</body>`,
          mediaKeyboardViolation,
        ),
      ).toEqual({ violation: null, untested: true });
      const { violation } = await withProbePage(
        `<!doctype html><body>${broken}<audio controls id="second" tabindex="-1" preload="none" src="${TINY_WAV}"></audio></body>`,
        mediaKeyboardViolation,
      );
      expect(violation?.nodes.map((node) => node.target[0])).toEqual([
        "#second",
      ]);
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
