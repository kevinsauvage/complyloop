import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

import { pinnedLookup } from "./guard-proxy.ts";
import { type DnsLookup, resolveSafeRuntimeUrl } from "./url-safety.ts";

/** GET one URL from the address that passed the SSRF check. Redirects are returned, not followed. */
export async function pinnedFetch(
  url: string,
  options: {
    lookup?: DnsLookup;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  },
): Promise<Response> {
  const { href, records } = await resolveSafeRuntimeUrl(url, options);
  const { get } = href.startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    get(
      href,
      {
        agent: false,
        headers: options.headers,
        lookup: pinnedLookup(records),
        signal: options.signal,
      },
      (reply) => {
        const status = reply.statusCode ?? 0;
        if (status < 200 || status > 599) {
          reply.destroy();
          reject(new Error(`Unexpected HTTP status ${status}`));
          return;
        }
        const empty = status === 204 || status === 205 || status === 304;
        if (empty) reply.resume();
        const location = reply.headers.location;
        resolve(
          new Response(
            empty ? null : (Readable.toWeb(reply) as ReadableStream),
            { status, headers: location ? { location } : {} },
          ),
        );
      },
    ).on("error", reject);
  });
}
