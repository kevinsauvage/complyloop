#!/usr/bin/env tsx
import {
  createPostgresClient,
  type DrizzleDb,
  getDrizzle,
} from "@complyloop/db/postgres";

import { loadLocalEnv } from "./env";

export { loadLocalEnv, getDrizzle };
export type { DrizzleDb };

export function requireDatabaseUrl(message: string): string {
  loadLocalEnv();
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    console.error(message);
    process.exit(1);
  }
  return url;
}

export function openScriptClient(
  url: string,
  max = 1,
): ReturnType<typeof createPostgresClient> {
  return createPostgresClient(url, { max });
}
