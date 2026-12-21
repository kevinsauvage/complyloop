import { sql } from "drizzle-orm";

import { getDrizzle } from "@complyloop/db/postgres";

import { reportWarning } from "@/server/observability";

/** Public scrape target: cache 200s for 10s so bursts don't fan out into Postgres; 503s stay live. */
const HEALTH_CACHE_TTL_MS = 10_000;

let cached: { at: number; body: Record<string, unknown> } | null = null;

export function __resetHealthCacheForTests(): void {
  cached = null;
}

/** Public and unauthenticated: no queue depth or timing, which would be free recon. */
export async function GET(): Promise<Response> {
  const started = Date.now();
  if (
    process.env.NODE_ENV !== "test" &&
    cached &&
    started - cached.at < HEALTH_CACHE_TTL_MS
  ) {
    return Response.json(cached.body, { status: 200 });
  }
  try {
    const drizzle = await getDrizzle();
    await drizzle.execute(sql`SELECT 1`);
    const body = { status: "ok", database: "up" };
    if (process.env.NODE_ENV !== "test") {
      cached = { at: started, body };
    }
    return Response.json(body, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Database unavailable.";
    reportWarning(message, { code: "health_database_down" });
    return Response.json(
      {
        status: "unavailable",
        database: "down",
        error: "Database unavailable.",
      },
      { status: 503 },
    );
  }
}
