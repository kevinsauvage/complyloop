import http from "node:http";
import type { LookupFunction, Socket } from "node:net";
import net from "node:net";
import type { Duplex } from "node:stream";

import {
  connectHostname,
  type DnsLookup,
  resolveSafeRuntimeUrl,
} from "./url-safety.ts";

const CONNECT_TIMEOUT_MS = 30_000;

export interface GuardProxy {
  url: string;
  close(): Promise<void>;
}

/** Connects only to addresses that were just checked: no second DNS answer can change the target. */
async function dial(url: string, lookup?: DnsLookup): Promise<Socket> {
  const { href, records } = await resolveSafeRuntimeUrl(url, { lookup });
  const target = new URL(href);
  const socket = net.connect({
    host: connectHostname(target),
    port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
    lookup: pinnedLookup(records),
  });
  const timer = setTimeout(
    () => socket.destroy(new Error("Connection timed out")),
    CONNECT_TIMEOUT_MS,
  );
  socket.once("connect", () => clearTimeout(timer));
  socket.once("close", () => clearTimeout(timer));
  return socket;
}

export function pinnedLookup(
  records: ReadonlyArray<{ address: string; family: number }>,
): LookupFunction {
  return (_hostname, options, callback) => {
    const [first] = records;
    if (options.all) callback(null, [...records]);
    else callback(null, first?.address ?? "", first?.family);
  };
}

function join(client: Duplex, upstream: Socket): void {
  client.on("close", () => upstream.destroy());
  upstream.on("close", () => client.destroy());
  client.pipe(upstream);
  upstream.pipe(client);
}

/**
 * Forward proxy that applies the SSRF rules where the connection is made. Playwright routes never
 * see redirects of a page, WebSockets or the address Chromium finally connects to.
 */
export async function startGuardProxy(options?: {
  lookup?: DnsLookup;
}): Promise<GuardProxy> {
  const server = http.createServer(async (request, response) => {
    let socket: Socket;
    try {
      socket = await dial(request.url ?? "", options?.lookup);
    } catch {
      // Never answer for the site: an error page from here could be audited as the site's own.
      response.destroy();
      return;
    }
    if (response.destroyed) {
      socket.destroy();
      return;
    }
    const headers = { ...request.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = http.request(
      request.url ?? "",
      { method: request.method, headers, createConnection: () => socket },
      (reply) => {
        reply.on("error", () => response.destroy());
        try {
          response.writeHead(reply.statusCode ?? 502, reply.rawHeaders);
        } catch {
          // A status or header Node refuses to send again.
          socket.destroy();
          response.destroy();
          return;
        }
        reply.pipe(response);
      },
    );
    upstream.on("error", () => response.destroy());
    response.on("close", () => socket.destroy());
    request.pipe(upstream);
  });

  server.on("connect", async (request, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    let upstream: Socket;
    try {
      upstream = await dial(`https://${request.url}`, options?.lookup);
    } catch {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    if (client.destroyed) {
      upstream.destroy();
      return;
    }
    upstream.once("error", () =>
      client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"),
    );
    upstream.once("connect", () => {
      upstream.removeAllListeners("error");
      upstream.on("error", () => client.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      join(client, upstream);
    });
    client.on("close", () => upstream.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref();
  const address = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

let shared: Promise<GuardProxy> | null = null;

/** One per process, like the browser that uses it. */
export async function guardProxyUrl(): Promise<string> {
  shared ??= startGuardProxy();
  try {
    return (await shared).url;
  } catch (error) {
    shared = null;
    throw error;
  }
}
