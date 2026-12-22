/** `html-validate-runtime.ts` re-inlines the 197/200 truncation (serialized, cannot import): keep identical. */

export const HTML_SNIPPET_TRUNCATE_LENGTH = 197;

export const HTML_SNIPPET_MAX_LENGTH = 200;

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Numeric literals, not the consts, so `.toString()` stays self-contained. */
export function htmlSnippet(html: string): string {
  const trimmed = html.replace(/\s+/g, " ").trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 197)}…` : trimmed;
}

export function normalizeSnippetKey(text: string): string {
  return collapseWhitespace(text).toLowerCase();
}

/** axe lists one entry per frame, and a nested list per shadow root. */
export function selectorFromTarget(
  target: ReadonlyArray<string | readonly string[]>,
): string {
  return target.flat().filter(Boolean).join(" >>> ") || "(unknown)";
}

export const ELEMENT_LABEL_TEXT_MAX_LENGTH = 80;

/** Axe gives no accessible name: derive it from markup before `htmlSnippet` truncates the text. */
export function describeAxeElement(html: string, selector: string): string {
  const tagMatch = /^<\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(html);
  const tag = tagMatch?.[1]?.toLowerCase() ?? "element";
  const text = visibleTextOf(html);
  if (text) return `${tag} \u201c${text}\u201d`;
  const named = namingAttributeOf(html);
  if (named) return `${tag} \u201c${named}\u201d`;
  return `${tag} (${selector})`;
}

/** Returns "" for markup soup or a snippet cut mid-tag: never a label. */
export function visibleTextOf(html: string): string {
  // A fragment cut mid-tag has no `>` and would leak class soup as text.
  const withoutTags = html.replace(/<[^>]*>/g, " ").replace(/<[^>]*$/g, " ");
  const collapsed = withoutTags.replace(/\s+/g, " ").trim();
  const decoded = collapsed
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  if (/[=<>[\]{}]/.test(decoded)) return "";
  return decoded.length > ELEMENT_LABEL_TEXT_MAX_LENGTH
    ? `${decoded.slice(0, ELEMENT_LABEL_TEXT_MAX_LENGTH - 1)}\u2026`
    : decoded;
}

export function namingAttributeOf(html: string): string {
  const openingTag = html.match(/^<[^>]*/)?.[0] ?? "";
  for (const attribute of [
    "alt",
    "aria-label",
    "value",
    "title",
    "placeholder",
  ]) {
    const match = new RegExp(
      `${attribute}\\s*=\\s*["']([^"']{1,80})["']`,
      "i",
    ).exec(openingTag);
    const value = match?.[1]?.replace(/\s+/g, " ").trim();
    if (value) return value;
  }
  return "";
}
