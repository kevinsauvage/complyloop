import { describe, expect, it } from "vitest";

import { formErrorSubmitViolation } from "./form-error-submit";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

describe("formErrorSubmitViolation", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "leaves browser-native validation alone",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <form>
            <label for="email">Email</label>
            <input id="email" name="email" type="email" required />
            <button type="submit">Envoyer</button>
          </form>
        </body></html>
      `,
        async (page) => {
          expect(await formErrorSubmitViolation(page)).toEqual({
            violation: null,
            untested: false,
          });
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "flags a custom error (aria-invalid) with no aria association after submit",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <form id="f">
            <label for="email">Email</label>
            <input id="email" name="email" type="email" />
            <p id="email-error">Veuillez saisir un email valide.</p>
            <button type="submit">Envoyer</button>
          </form>
          <script>
            document.getElementById("f").addEventListener("submit", (e) => {
              e.preventDefault();
              document.getElementById("email").setAttribute("aria-invalid", "true");
            });
          </script>
        </body></html>
      `,
        async (page) => {
          const { violation } = await formErrorSubmitViolation(page);
          expect(violation?.id).toBe("form-error-association");
          expect(
            violation?.nodes.some((n) => n.html.includes('id="email"')),
          ).toBe(true);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "passes when errors are associated",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <form id="f">
            <label for="email">Email</label>
            <input id="email" name="email" type="email" aria-describedby="email-error" />
            <p id="email-error">Veuillez saisir un email valide.</p>
            <button type="submit">Envoyer</button>
          </form>
          <script>
            document.getElementById("f").addEventListener("submit", (e) => {
              e.preventDefault();
              document.getElementById("email").setAttribute("aria-invalid", "true");
            });
          </script>
        </body></html>
      `,
        async (page) => {
          const { violation } = await formErrorSubmitViolation(page);
          expect(violation).toBeNull();
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "never lets the probe send a write request to the audited site",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <form id="f" method="post" action="/subscribe">
            <label for="email">Email</label>
            <input id="email" name="email" type="email" />
            <button type="submit">Envoyer</button>
          </form>
        </body></html>
      `,
        async (page) => {
          let reachedNetwork = false;
          await page.route("**/subscribe", async (route) => {
            reachedNetwork = true;
            await route.fulfill({ status: 200, body: "ok" });
          });
          await formErrorSubmitViolation(page);
          expect(reachedNetwork).toBe(false);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "blocks fetch writes fired from the page's own submit handler",
    async () => {
      await withProbePage(
        `
        <!doctype html><html lang="fr"><body>
          <form id="f">
            <label for="email">Email</label>
            <input id="email" name="email" type="email" />
            <button type="submit">Envoyer</button>
          </form>
          <script>
            document.getElementById("f").addEventListener("submit", (e) => {
              e.preventDefault();
              fetch("/api/subscribe", { method: "POST", body: "x" }).catch(() => {});
            });
          </script>
        </body></html>
      `,
        async (page) => {
          let reachedNetwork = false;
          await page.route("**/api/subscribe", async (route) => {
            reachedNetwork = true;
            await route.fulfill({ status: 200, body: "ok" });
          });
          await formErrorSubmitViolation(page);
          expect(reachedNetwork).toBe(false);
        },
        { routable: true },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  const form = (attributes: string, script: string) => `
    <!doctype html><html lang="en"><body>
      <form><input type="email" required /><button>Join</button></form>
      <form id="f" ${attributes}>
        <label for="email">Email</label><input id="email" />
        <button type="submit">Send</button>
      </form>
      <script>document.getElementById("f").onsubmit = (e) => { e.preventDefault(); ${script} };</script>
    </body></html>`;

  it.skipIf(!chromiumExecutableAvailable())(
    "submits every form, the self-validated ones included",
    async () => {
      await withProbePage(
        form("novalidate", 'email.setAttribute("aria-invalid", "true");'),
        async (page) => {
          const { violation, untested } = await formErrorSubmitViolation(page);
          expect(violation?.nodes[0]?.html).toContain('id="email"');
          expect(untested).toBe(false);
        },
      );
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.skipIf(!chromiumExecutableAvailable())(
    "says so when a form could not be judged",
    async () => {
      for (const attributes of [
        "novalidate",
        'novalidate style="display:none"',
      ])
        await withProbePage(form(attributes, ""), async (page) => {
          expect(await formErrorSubmitViolation(page)).toEqual({
            violation: null,
            untested: true,
          });
        });
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
