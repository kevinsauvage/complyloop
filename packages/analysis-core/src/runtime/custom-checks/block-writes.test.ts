import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { silenceSockets } from "./block-writes";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "./playwright-page";
import { registerPlaywrightBrowserTeardown } from "./playwright-test-teardown";

registerPlaywrightBrowserTeardown();

/** Paths of the sockets that sent something. */
const received: string[] = [];

/** Sends every 50 ms once `go` is set, so a missed block shows up. */
const sender = (path: string) =>
  `const s = new WebSocket("ws://" + HOST + "${path}");
   s.onopen = () => setInterval(() => s.send("x"), 50);`;

const server = http.createServer((request, response) => {
  const host = JSON.stringify(request.headers.host);
  response.setHeader("content-type", "text/html");
  if (request.url === "/frame") {
    response.end(
      `<script>const HOST=${host};${sender("/from-frame")}</script>`,
    );
    return;
  }
  if (request.url === "/worker.js") {
    response.setHeader("content-type", "text/javascript");
    response.end(`const HOST=${host};${sender("/from-worker")}`);
    return;
  }
  response.end(
    `<iframe src="/frame"></iframe><script>const HOST=${host};${sender("/from-page")};new Worker("/worker.js")</script>`,
  );
});
server.on("upgrade", (request, socket) => {
  const accept = createHash("sha1")
    .update(
      `${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
    )
    .digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.on("data", (frame: Buffer) => {
    // Text messages only: closing a page also sends a close frame.
    if ((frame[0]! & 0x0f) === 1) received.push(request.url ?? "");
  });
  socket.on("error", () => undefined);
});

beforeAll(() => new Promise<void>((done) => void server.listen(0, done)));
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe("silenceSockets", () => {
  it.skipIf(!chromiumExecutableAvailable())(
    "stops messages from the page, its frames and its workers, also after a frame reloads",
    async () => {
      await withProbePage("", async (page) => {
        await page.goto(
          `http://localhost:${(server.address() as AddressInfo).port}/`,
        );
        await expect
          .poll(() => [...new Set(received)].sort(), { timeout: 10_000 })
          .toEqual(["/from-frame", "/from-page", "/from-worker"]);

        await silenceSockets(page);
        await page.waitForTimeout(200);
        received.length = 0;
        await page.waitForTimeout(400);
        expect(received).toEqual([]);

        await page.frames()[1]!.goto(page.url() + "frame");
        await page.waitForTimeout(400);
        expect(received).toEqual([]);
      });
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS,
  );
});
