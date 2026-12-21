import "server-only";

import { isPublicError } from "@complyloop/analysis-core/contract/public-error";

/** Substring match on throw-site prefixes; tests pin every message so a rewording fails loudly. */
export type ConnectFailureCause =
  | "no-installation"
  | "repo-not-on-install"
  | "repo-not-found"
  | "token-revoked"
  | "token-missing"
  | "unknown";

const CAUSE_PATTERNS: ReadonlyArray<{
  cause: Exclude<ConnectFailureCause, "unknown">;
  fragments: readonly string[];
}> = [
  {
    cause: "no-installation",
    fragments: [
      "No GitHub App installations found",
      "not available on your account",
    ],
  },
  {
    cause: "repo-not-on-install",
    fragments: [
      "not accessible via the selected GitHub App installation",
      "not available via your GitHub App installations",
      "is already connected",
    ],
  },
  {
    cause: "repo-not-found",
    fragments: ["Could not load repository"],
  },
  {
    cause: "token-revoked",
    fragments: ["GitHub revoked"],
  },
  {
    cause: "token-missing",
    fragments: ["access token missing", "Could not read your GitHub token"],
  },
];

export function classifyConnectFailure(error: unknown): ConnectFailureCause {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : null;
  if (!message) return "unknown";
  // Never reinterpret a raw provider message as a repair cause.
  if (!isPublicError(error)) return "unknown";
  for (const { cause, fragments } of CAUSE_PATTERNS) {
    if (fragments.some((fragment) => message.includes(fragment))) {
      return cause;
    }
  }
  return "unknown";
}
