const FALLBACK = "/projects";
const ANY_ORIGIN = "http://callback.invalid";

/** Checks the parsed result, not the raw string: URL parsers drop tabs and dots that hide `//evil.com`. */
export function safeCallbackUrl(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return FALLBACK;
  let url: URL;
  try {
    url = new URL(value, ANY_ORIGIN);
  } catch {
    return FALLBACK;
  }
  if (url.origin !== ANY_ORIGIN || url.pathname.startsWith("//")) {
    return FALLBACK;
  }
  return `${url.pathname}${url.search}`;
}
