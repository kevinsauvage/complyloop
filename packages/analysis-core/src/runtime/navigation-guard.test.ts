import { describe, expect, it, vi } from "vitest";

import {
  blockWriteRequests,
  installNavigationGuard,
} from "./navigation-guard.ts";

type Handler = (route: unknown) => Promise<void>;

async function setup({
  url = "https://public.test/img.png",
  main = false,
  method = "GET",
  readOnly = false,
} = {}) {
  let handler: Handler = async () => undefined;
  const context = {
    route: async (_pattern: string, fn: Handler) => {
      handler = fn;
    },
    on: () => undefined,
  };
  const lookup = async (host: string) =>
    host === "internal.test"
      ? [{ address: "10.0.0.5", family: 4 }]
      : host === "gone.test"
        ? Promise.reject(new Error("ENOTFOUND"))
        : [{ address: "93.184.216.34", family: 4 }];
  const guard = await installNavigationGuard(context as never, lookup);
  const release = readOnly
    ? blockWriteRequests(context as never)
    : () => undefined;
  const route = {
    request: () => ({
      url: () => url,
      method: () => method,
      resourceType: () => (main ? "document" : "image"),
      isNavigationRequest: () => main,
      frame: () => ({ parentFrame: () => null }),
    }),
    abort: vi.fn(async () => undefined),
    continue: vi.fn(async () => undefined),
  };
  await handler(route);
  return { guard, route, release, handler };
}

describe("navigation guard", () => {
  it("drops an unresolvable subresource without failing the page", async () => {
    const { guard, route } = await setup({ url: "https://gone.test/x.js" });
    expect(route.abort).toHaveBeenCalledWith("namenotresolved");
    await expect(guard.blockedReason()).resolves.toBeNull();
  });

  it("still blocks an unresolvable main document", async () => {
    const { guard, route } = await setup({
      url: "https://gone.test/",
      main: true,
    });
    expect(route.abort).toHaveBeenCalledWith("blockedbyclient");
    await expect(guard.blockedReason()).resolves.not.toBeNull();
  });

  it("refuses writes only while the context is read-only", async () => {
    const blocked = await setup({ method: "POST", readOnly: true });
    expect(blocked.route.abort).toHaveBeenCalledWith("blockedbyclient");
    await expect(blocked.guard.blockedReason()).resolves.toBeNull();

    blocked.release();
    await blocked.handler(blocked.route);
    expect(blocked.route.continue).toHaveBeenCalledTimes(1);

    const read = await setup({ readOnly: true });
    expect(read.route.continue).toHaveBeenCalledTimes(1);
  });

  it("refuses a page that landed on a private host", async () => {
    const { guard } = await setup();
    await expect(
      guard.assertPageAllowed("https://internal.test/"),
    ).rejects.toThrow();
    await expect(
      guard.assertPageAllowed("https://public.test/"),
    ).resolves.toBeUndefined();
  });
});
