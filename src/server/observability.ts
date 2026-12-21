import "server-only";

import * as Sentry from "@sentry/nextjs";

import { redactSecrets } from "./redact";

export interface ReportContext {
  code?: string;
  userId?: string | null;
  orgId?: string | null;
  projectId?: string | null;
  digest?: string;
  [key: string]: unknown;
}

function applyReportContext(
  scope: {
    setExtra: (key: string, extra: unknown) => void;
    setUser: (user: { id: string } | null) => void;
    setTag: (key: string, value: string) => void;
  },
  context: ReportContext | undefined,
): void {
  if (!context) return;
  for (const [key, value] of Object.entries(context)) {
    if (value !== undefined) scope.setExtra(key, value);
  }
  if (context.userId) scope.setUser({ id: String(context.userId) });
  if (context.code) scope.setTag("code", String(context.code));
}

function redactError(error: Error): Error {
  const sanitized = new Error(redactSecrets(error.message));
  sanitized.name = error.name;
  if (error.stack) sanitized.stack = redactSecrets(error.stack);
  return sanitized;
}

/** Context is free-form (site URLs, engine errors) and reaches console and Sentry: redact it. */
function redactContext(
  context: ReportContext | undefined,
): ReportContext | undefined {
  if (!context) return undefined;
  const safe: ReportContext = {};
  for (const [key, value] of Object.entries(context)) {
    safe[key] = typeof value === "string" ? redactSecrets(value) : value;
  }
  return safe;
}

export function reportError(error: unknown, context?: ReportContext): void {
  const safeContext = redactContext(context);
  const message = redactSecrets(
    error instanceof Error ? error.message : String(error),
  );
  console.error(`[error] ${message}`, {
    ...safeContext,
    ...(error instanceof Error
      ? { name: error.name, stack: redactSecrets(error.stack ?? "") }
      : {}),
  });

  Sentry.withScope((scope) => {
    applyReportContext(scope, safeContext);
    if (error instanceof Error) {
      Sentry.captureException(redactError(error));
    } else {
      Sentry.captureMessage(message, "error");
    }
  });
}

export function reportWarning(message: string, context?: ReportContext): void {
  const safeMessage = redactSecrets(message);
  const safeContext = redactContext(context);
  console.warn(`[warning] ${safeMessage}`, safeContext ?? "");
  Sentry.withScope((scope) => {
    applyReportContext(scope, safeContext);
    Sentry.captureMessage(safeMessage, "warning");
  });
}

/** Console-only, never Sentry: high-volume happy paths. Never pass tokens or headers. */
export function reportEvent(message: string, context?: ReportContext): void {
  console.info(
    `[event] ${redactSecrets(message)}`,
    redactContext(context) ?? "",
  );
}
