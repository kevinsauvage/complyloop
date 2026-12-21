import { sentryInitOptions } from "./init";

type ClientSentry = typeof import("@sentry/nextjs");

let loading: Promise<ClientSentry | null> | null = null;

/** Loaded on demand: ~134 KB that only an error boundary or a poor web vital needs. */
export function clientSentry(): Promise<ClientSentry | null> {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn) return Promise.resolve(null);
  loading ??= import("@sentry/nextjs").then((Sentry) => {
    Sentry.init(sentryInitOptions(dsn));
    return Sentry;
  });
  return loading;
}
