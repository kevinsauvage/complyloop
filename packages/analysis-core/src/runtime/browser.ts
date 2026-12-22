import type { Browser } from "playwright-core";

import { guardProxyUrl } from "./guard-proxy.ts";

let sharedBrowser: Browser | null = null;

/** A timed-out teardown may have leaked a context: launch fresh next time. */
let sharedBrowserTainted = false;

/** `page.close()` has hung for minutes on pages with open connections; never sink a finished scan on it. */
const TEARDOWN_TIMEOUT_MS = 15_000;

export async function closeTeardown(
  label: "page" | "context",
  closing: Promise<void>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      closing,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} close timed out`)),
          TEARDOWN_TIMEOUT_MS,
        );
      }),
    ]);
  } catch {
    sharedBrowserTainted = true;
    console.warn(
      `[warning] runtime ${label} close timed out; continuing with collected findings.`,
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The Actions worker hangs on the browser child process without this. */
export async function closeRuntimeBrowser(): Promise<void> {
  const browser = sharedBrowser;
  sharedBrowser = null;
  sharedBrowserTainted = false;
  if (!browser) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      browser.close(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("browser close timed out")),
          TEARDOWN_TIMEOUT_MS,
        );
      }),
    ]);
  } catch {
    console.warn(
      "[warning] runtime browser close timed out; continuing to exit.",
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Playwright passes all of `process.env` to Chromium; the worker holds DATABASE_URL and the App key. */
const BROWSER_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TZ",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "FONTCONFIG_PATH",
] as const;

export function browserEnv(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of BROWSER_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** WebRTC would otherwise send UDP around the proxy. */
export const NO_DIRECT_UDP =
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp";

function closeOnExit(): void {
  sharedBrowser?.close().catch(() => {});
}

/**
 * Sandbox on explicitly (Playwright disables it on Linux); runners need
 * `apparmor_restrict_unprivileged_userns=0`.
 */
export async function getBrowser(): Promise<Browser> {
  if (sharedBrowserTainted) {
    // No close attempt: close is what hung last time.
    sharedBrowser = null;
    sharedBrowserTainted = false;
  }
  if (!sharedBrowser) {
    console.info("[progress] runtime browser launch started");
    const { chromium } = await import("playwright-core");
    sharedBrowser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      env: browserEnv(),
      proxy: { server: await guardProxyUrl() },
      args: [NO_DIRECT_UDP],
    });
    process.off("exit", closeOnExit).on("exit", closeOnExit);
  }
  return sharedBrowser;
}
