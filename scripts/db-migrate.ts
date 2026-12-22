#!/usr/bin/env tsx
/** Applies `drizzle/*.sql` in order, under a database lock so two deploys cannot race. */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { drizzle } from "drizzle-orm/postgres-js";

import { installJobQueue } from "../packages/db/src/job-queue";
import { openScriptClient, requireDatabaseUrl } from "./db";

const MIGRATION_LOCK = "hashtext('_complyloop_migrations')::bigint";

async function applyMigrations(
  url: string,
  dir: string,
  files: string[],
): Promise<void> {
  const sql = await openScriptClient(url, 1);
  try {
    // Session-scoped: a crashed run frees it when its connection drops.
    await sql.unsafe(`SELECT pg_advisory_lock(${MIGRATION_LOCK});`);
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS "_complyloop_migrations" (
        "id" text PRIMARY KEY,
        "applied_at" timestamptz NOT NULL DEFAULT now()
      );
    `);
    for (const file of files) {
      const applied = await sql<{ id: string }[]>`
        SELECT id FROM "_complyloop_migrations" WHERE id = ${file}
      `;
      if (applied.length > 0) {
        console.log("skip", file);
        continue;
      }
      const body = fs.readFileSync(path.join(dir, file), "utf8");
      // One transaction per file, so a failed file can be applied again from the start.
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`
          INSERT INTO "_complyloop_migrations" (id) VALUES (${file})
        `;
      });
      console.log("Applied", file);
    }
  } finally {
    await sql
      .unsafe(`SELECT pg_advisory_unlock(${MIGRATION_LOCK});`)
      .catch(() => {
        // Lock may already be gone if the connection died mid-run.
      });
    await sql.end({ timeout: 5 });
  }
}

export async function applyPendingMigrations(url: string): Promise<void> {
  const dir = path.join(process.cwd(), "drizzle");
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  await applyMigrations(url, dir, files);
  // pg-boss owns and versions the `pgboss` schema; it installs or upgrades it
  // under its own advisory lock.
  const client = await openScriptClient(url, 1);
  try {
    await installJobQueue(drizzle(client));
  } finally {
    await client.end({ timeout: 5 });
  }
  console.log("Job queue ready");
}

async function main(): Promise<void> {
  const url = requireDatabaseUrl(
    "DATABASE_URL is required. Set it in .env.local or the environment.",
  );
  await applyPendingMigrations(url);
}

// `db-reset.ts` imports this file.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
