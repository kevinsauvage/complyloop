import { describe, expect, it, vi } from "vitest";

import { installNavigationGuard } from "./navigation-guard.ts";

type Handler = (route: unknown) => Promise<void>;

function fakeResponse(status: number, location?: string) {
  return {
    status: () => status,
    headers: () => (location ? { location } : {}),
  };
}

async function setup(
  responses: ReturnType<typeof fakeResponse>[],
  { url = "https://public.test/img.png", main = false } = {},
) {
  let handler: Handler = async () => undefined;
  const context = {
    route: async (_pattern: string, fn: Handler) => {
      handler = fn;
    },
  };
  const lookup = async (host: string) =>
    host === "internal.test"
      ? [{ address: "10.0.0.5", family: 4 }]
      : host === "gone.test"
        ? Promise.reject(new Error("ENOTFOUND"))
        : [{ address: "93.184.216.34", family: 4 }];
  const guard = await installNavigationGuard(context as never, lookup);
  const fetch = vi.fn(async () => responses.shift() ?? fakeResponse(200));
  const route = {
    request: () => ({
      url: () => url,
      resourceType: () => (main ? "document" : "image"),
      isNavigationRequest: () => main,
      frame: () => ({ parentFrame: () => null }),
    }),
    fetch,
    fulfill: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
    continue: vi.fn(async () => undefined),
  };
  await handler(route);
  return { guard, route, fetch };
}

describe("navigation guard", () => {
  it("blocks a subresource redirect to a private host", async () => {
    const { guard, route } = await setup([
      fakeResponse(302, "https://internal.test/secret.png"),
    ]);
    expect(route.abort).toHaveBeenCalledWith("blockedbyclient");
    expect(route.fulfill).not.toHaveBeenCalled();
    expect(guard.blockedReason()).not.toBeNull();
  });

  it("drops an unresolvable subresource without failing the page", async () => {
    const { guard, route } = await setup([], { url: "https://gone.test/x.js" });
    expect(route.abort).toHaveBeenCalledWith("namenotresolved");
    expect(guard.blockedReason()).toBeNull();
  });

  it("still blocks an unresolvable main document", async () => {
    const { guard, route } = await setup([], {
      url: "https://gone.test/",
      main: true,
    });
    expect(route.abort).toHaveBeenCalledWith("blockedbyclient");
    expect(guard.blockedReason()).not.toBeNull();
  });

  it("fulfills a subresource whose redirects stay public", async () => {
    const { route, fetch } = await setup([
      fakeResponse(302, "https://cdn.test/a.png"),
      fakeResponse(200),
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(route.fulfill).toHaveBeenCalled();
    expect(route.abort).not.toHaveBeenCalled();
  });

  it("refuses a page that landed on a private host", async () => {
    const { guard } = await setup([fakeResponse(200)]);
    await expect(
      guard.assertPageAllowed("https://internal.test/"),
    ).rejects.toThrow();
    await expect(
      guard.assertPageAllowed("https://public.test/"),
    ).resolves.toBeUndefined();
  });
});
