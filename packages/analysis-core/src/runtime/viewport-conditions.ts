import type { Page } from "playwright-core";

export const MOBILE_VIEWPORT = { width: 320, height: 568 } as const;

export const TARGET_SIZE_AXE_RULE = "target-size";

export const MOBILE_TARGET_SIZE_LABEL = "320×568";

export const COARSE_POINTER_LABEL = "pointer: coarse";

export const TARGET_SIZE_ENHANCED_MIN_PX = 44;

/** `emulateMedia` has no `pointer`; Chromium reports `pointer: coarse` under mobile + touch emulation. */
export async function emulateCoarsePointer<T>(
  page: Page,
  run: () => Promise<T>,
): Promise<T> {
  const session = await page.context().newCDPSession(page);
  const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
  await session.send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await session.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  try {
    return await run();
  } finally {
    await session.send("Emulation.setTouchEmulationEnabled", {
      enabled: false,
    });
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
  }
}
