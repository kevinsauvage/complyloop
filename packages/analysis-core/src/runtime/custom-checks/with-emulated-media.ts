import type { Page } from "playwright-core";

type EmulateMediaOptions = Parameters<Page["emulateMedia"]>[0];

/** Restore in `finally`: a thrown evaluate must not leave the page in forced-colors. */
export async function withEmulatedMedia<T>(
  page: Page,
  active: EmulateMediaOptions,
  reset: EmulateMediaOptions,
  fn: () => Promise<T>,
): Promise<T> {
  await page.emulateMedia(active);
  try {
    return await fn();
  } finally {
    await page.emulateMedia(reset);
  }
}
