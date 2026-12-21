import "server-only";

import { headers } from "next/headers";

/** A spoofed Host only affects the requester's own clipboard: never use this for redirects or auth. */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host =
    (h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000")
      .split(",")[0]
      ?.trim() ?? "localhost:3000";
  const proto =
    h.get("x-forwarded-proto")?.split(",")[0]?.trim() ??
    (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}
