/** Client-safe: the browser Sentry init uses it too. */
type Redaction = readonly [RegExp, string];

const TOKEN_SHAPES: readonly Redaction[] = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    "***",
  ],
  [/:\/\/[^@\s/"'`]+@/g, "://***@"],
  // Before the generic `sk-` rule, which would leave the key body behind.
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, "***"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}/g, "***"],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g, "***"],
  [/\bwhsec_[A-Za-z0-9+/=_-]{16,}/g, "***"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "***"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "***"],
  [/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9._-]{16,}/g, "***"],
  [/\bvck_[A-Za-z0-9_-]{8,}/g, "***"],
  [/\bAQ\.[A-Za-z0-9_-]{20,}/g, "***"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "***"],
];

const SECRET_NAME =
  "(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|client[_-]?secret)";

const TEXT_REDACTIONS: readonly Redaction[] = [
  ...TOKEN_SHAPES,
  [/(authorization\s*[:=]\s*(?:bearer|basic|token)\s+)\S+/gi, "$1***"],
  [/\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***"],
  [
    new RegExp(`(${SECRET_NAME}["']?\\s*[:=]\\s*)(["'])[^"'\\n]+\\2`, "gi"),
    "$1$2***$2",
  ],
  [
    new RegExp(`(${SECRET_NAME}["']?\\s*[:=]\\s*)(["']?)[^\\s"',}]+`, "gi"),
    "$1$2***",
  ],
];

/** Code names its secrets all the time (`password={password}`): only a literal value is one. */
const SOURCE_REDACTIONS: readonly Redaction[] = [
  ...TOKEN_SHAPES,
  [new RegExp(`([?&]${SECRET_NAME}=)(?!\\$\\{)[^\\s"'\`&]+`, "gi"), "$1***"],
  [/\b(bearer|basic)\s+(?=[^\s"'`]*\d)[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***"],
  [
    new RegExp(
      `(${SECRET_NAME}["']?\\s*[:=]\\s*\\{?\\s*)(["'\`])(?!\\$\\{)[^\\s"'\`]+\\2`,
      "gi",
    ),
    "$1$2***$2",
  ],
];

function applyRedactions(text: string, rules: readonly Redaction[]): string {
  return rules.reduce(
    (redacted, [pattern, replacement]) =>
      redacted.replace(pattern, replacement),
    text,
  );
}

/** Logs, error messages and page content. */
export function redactSecrets(text: string): string {
  return applyRedactions(text, TEXT_REDACTIONS);
}

/** Source code, which must still match the file after redaction. */
export function redactSourceSecrets(text: string): string {
  return applyRedactions(text, SOURCE_REDACTIONS);
}
