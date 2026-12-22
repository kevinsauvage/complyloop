import http from "node:http";
import net from "node:net";

import { type Browser, chromium } from "playwright-core";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { NO_DIRECT_UDP } from "./browser.ts";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
} from "./custom-checks/playwright-page";
import {
  type GuardProxy,
  pinnedLookup,
  startGuardProxy,
} from "./guard-proxy.ts";
import {
  blockWriteRequests,
  INCOMPLETE_PAGE_MESSAGE,
  installNavigationGuard,
} from "./navigation-guard.ts";
import { pinnedFetch } from "./pinned-fetch.ts";
import { UNSAFE_RUNTIME_URL_MESSAGE } from "./url-safety.ts";

const PUBLIC_IP = "93.184.216.34";
const PRIVATE_IP = "10.0.0.5";

const lookup = vi.fn(async (host: string) => [
  { address: host.startsWith("internal") ? PRIVATE_IP : PUBLIC_IP, family: 4 },
]);

const dialled: string[] = [];
let internalHits = 0;
let site: http.Server;
let internal: http.Server;
let proxy: GuardProxy;

const portOf = (server: http.Server) =>
  (server.address() as net.AddressInfo).port;
const listen = (server: http.Server) =>
  new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

beforeAll(async () => {
  internal = http.createServer((_request, response) => {
    internalHits += 1;
    response.end("secret");
  });
  internal.on("upgrade", (_request, socket) => {
    internalHits += 1;
    socket.destroy();
  });
  await listen(internal);

  site = http.createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://site");
    if (pathname.startsWith("/to-")) {
      const target = {
        "/to-loopback": `http://127.0.0.1:${portOf(internal)}/`,
        "/to-private": "http://internal.test/",
        "/to-page": "http://other.test/page",
      }[pathname];
      response.writeHead(302, { location: target }).end();
      return;
    }
    if (pathname === "/dropped.css") {
      request.socket.destroy();
      return;
    }
    if (pathname === "/bad-status") {
      request.socket.end("HTTP/1.1 099 X\r\n\r\n");
      return;
    }
    if (pathname === "/bad-reason") {
      request.socket.end("HTTP/1.1 200 O\u0001K\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    response.setHeader("content-type", "text/html");
    if (pathname === "/unstyled" || pathname === "/hijacked") {
      const href =
        pathname === "/unstyled"
          ? "/dropped.css"
          : "http://cdn.test/to-private";
      response.end(`<title>t</title><link rel="stylesheet" href="${href}">`);
      return;
    }
    if (pathname === "/frames") {
      response.end(
        `<title>t</title>${'<iframe src="/page"></iframe>'.repeat(12)}`,
      );
      return;
    }
    response.end(
      pathname === "/sockets"
        ? `<title>t</title><script>
            window.closed = Promise.all(
              ["ws://127.0.0.1:${portOf(internal)}/", "ws://internal.test/"].map(
                (url) => new Promise((done) => { new WebSocket(url).onclose = done; }),
              ),
            ).then(() => true);
          </script>`
        : "<title>page</title>",
    );
  });
  await listen(site);

  // The test site answers for the public address; every other dial is real.
  const connect = net.connect.bind(net);
  vi.spyOn(net, "connect").mockImplementation(((
    options: net.TcpNetConnectOpts,
  ) => {
    options.lookup?.(options.host ?? "", { all: true }, (_error, found) => {
      dialled.push(...(found as { address: string }[]).map((r) => r.address));
    });
    return connect({ host: "127.0.0.1", port: portOf(site) });
  }) as typeof net.connect);
  proxy = await startGuardProxy({ lookup });
});

beforeEach(() => {
  dialled.length = 0;
  internalHits = 0;
  lookup.mockClear();
});

afterAll(async () => {
  vi.restoreAllMocks();
  await proxy.close();
  site.close();
  internal.close();
});

function viaProxy(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(proxy.url);
    http
      .get({ host: hostname, port, path: url, agent: false }, (reply) => {
        reply.resume();
        resolve(reply.statusCode ?? 0);
      })
      .on("error", reject);
  });
}

function tunnel(authority: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(proxy.url);
    http
      .request({ host: hostname, port, method: "CONNECT", path: authority })
      .on("connect", (reply, socket) => {
        socket.destroy();
        resolve(reply.statusCode ?? 0);
      })
      .on("error", reject)
      .end();
  });
}

describe("guard proxy", () => {
  it("forwards to the address it checked", async () => {
    await expect(viaProxy("http://public.test/page")).resolves.toBe(200);
    await expect(tunnel("public.test:443")).resolves.toBe(200);
    expect(dialled).toEqual([PUBLIC_IP, PUBLIC_IP]);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it.each([
    "127.0.0.1:80",
    "localhost:80",
    "169.254.169.254:80",
    "[::1]:443",
    "internal.test:443",
    "metadata.google.internal:80",
    "public.test:5432",
  ])("never dials %s", async (authority) => {
    await expect(viaProxy(`http://${authority}/`)).rejects.toThrow();
    await expect(tunnel(authority)).resolves.toBe(403);
    expect(dialled).toEqual([]);
  });

  it("refuses a host that turns private after an earlier check", async () => {
    await expect(viaProxy("http://public.test/")).resolves.toBe(200);
    lookup.mockResolvedValueOnce([{ address: PRIVATE_IP, family: 4 }]);
    await expect(viaProxy("http://public.test/")).rejects.toThrow();
    expect(dialled).toEqual([PUBLIC_IP]);
  });
});

describe("malformed upstream answers", () => {
  it("drops the response instead of crashing the worker", async () => {
    await expect(viaProxy("http://public.test/bad-status")).rejects.toThrow();
    // The reason phrase is dropped, the answer is kept.
    await expect(viaProxy("http://public.test/bad-reason")).resolves.toBe(200);
  });
});

describe("pinnedFetch", () => {
  it("refuses a private target before connecting", async () => {
    await expect(
      pinnedFetch("http://internal.test/", { lookup }),
    ).rejects.toThrow(UNSAFE_RUNTIME_URL_MESSAGE);
  });

  it("connects to the pinned address, whatever the name resolves to", async () => {
    const status = await new Promise((resolve, reject) => {
      http
        .get(
          {
            host: "does-not-resolve.invalid",
            port: portOf(site),
            agent: false,
            lookup: pinnedLookup([{ address: "127.0.0.1", family: 4 }]),
          },
          (reply) => {
            reply.resume();
            resolve(reply.statusCode);
          },
        )
        .on("error", reject);
    });
    expect(status).toBe(200);
  });
});

describe.skipIf(!chromiumExecutableAvailable())("guarded browser", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({
      proxy: { server: proxy.url },
      args: [NO_DIRECT_UDP],
    });
  }, PLAYWRIGHT_TEST_TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(path: string) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const guard = await installNavigationGuard(context, lookup);
    const page = await context.newPage();
    const failed = await page.goto(`http://public.test${path}`).then(
      () => false,
      () => true,
    );
    return { context, guard, page, failed };
  }

  it.each(["/to-loopback", "/to-private"])(
    "stops a page redirect %s and says why",
    async (path) => {
      const { context, guard, failed } = await open(path);
      expect(failed).toBe(true);
      await expect(guard.blockedReason()).resolves.toBe(
        UNSAFE_RUNTIME_URL_MESSAGE,
      );
      expect(internalHits).toBe(0);
      expect(dialled).not.toContain(PRIVATE_IP);
      await context.close();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it(
    "follows a public redirect",
    async () => {
      const { context, guard, page, failed } = await open("/to-page");
      expect(failed).toBe(false);
      expect(await page.title()).toBe("page");
      await expect(guard.blockedReason()).resolves.toBeNull();
      await context.close();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it.each([
    ["/hijacked", UNSAFE_RUNTIME_URL_MESSAGE],
    ["/unstyled", INCOMPLETE_PAGE_MESSAGE],
  ])(
    "refuses to audit %s, whose stylesheet never loaded",
    async (path, reason) => {
      const { context, guard, page } = await open(path);
      await page.waitForLoadState("load");
      await expect(guard.blockedReason()).resolves.toBe(reason);
      expect(dialled).not.toContain(PRIVATE_IP);
      await context.close();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it(
    "does not take many frames for a redirect loop",
    async () => {
      const { context, guard, page } = await open("/frames");
      await page.waitForLoadState("load");
      await expect(guard.blockedReason()).resolves.toBeNull();
      await context.close();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it(
    "keeps WebSockets away from private hosts without failing the page",
    async () => {
      const { context, guard, page, failed } = await open("/sockets");
      expect(failed).toBe(false);
      await page.evaluate(() => (window as { closed?: unknown }).closed);
      expect(lookup).toHaveBeenCalledWith("internal.test");
      expect(internalHits).toBe(0);
      expect(dialled).not.toContain(PRIVATE_IP);
      await expect(guard.blockedReason()).resolves.toBeNull();
      await context.close();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );

  it(
    "blocks a write sent through a fetch the page saved earlier",
    async () => {
      const { context, page } = await open("/page");
      const send = (method: string) =>
        page.evaluate(
          (method) =>
            (window as unknown as { saved: typeof fetch })
              .saved("/page", { method })
              .then(
                () => "sent",
                () => "blocked",
              ),
          method,
        );
      await page.evaluate(() => {
        Object.assign(window, { saved: window.fetch.bind(window) });
      });
      const allowWrites = blockWriteRequests(context);
      expect(await send("POST")).toBe("blocked");
      expect(await send("GET")).toBe("sent");
      allowWrites();
      expect(await send("POST")).toBe("sent");
      await context.close();
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
