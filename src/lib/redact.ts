/** Client-safe: the browser Sentry init uses it too. */
const REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/:\/\/[^@\s/]+@/g, "://***@"],
  [/(authorization\s*[:=]\s*(?:bearer|basic|token)\s+)\S+/gi, "$1***"],
  [/\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***"],
  // Before the generic `sk-` rule, which would leave the key body behind.
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, "***"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}/g, "***"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "***"],
  [/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9._-]{16,}/g, "***"],
  [/\bvck_[A-Za-z0-9_-]{8,}/g, "***"],
  [
    /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*)(["']?)[^\s"',}]+/gi,
    "$1$2***",
  ],
];

export function redactSecrets(text: string): string {
  return REDACTIONS.reduce(
    (redacted, [pattern, replacement]) =>
      redacted.replace(pattern, replacement),
    text,
  );
}
