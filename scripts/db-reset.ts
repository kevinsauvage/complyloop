#!/usr/bin/env tsx
/** Deletes everything in a local database: `npm run db:reset -- --confirm <database name>` */
import { openScriptClient, requireDatabaseUrl } from "./db";
import { applyPendingMigrations } from "./db-migrate";
import { assertResetAllowed } from "./reset-guard";

async function main(): Promise<void> {
  const url = requireDatabaseUrl(
    "DATABASE_URL is required. Set it in .env.local or the environment.",
  );
  const { host, database } = assertResetAllowed(url, process.argv);

  console.log(`Resetting "${database}" on ${host} …`);
  const sql = await openScriptClient(url, 1);
  try {
    await sql.unsafe(`
      DROP SCHEMA IF EXISTS pgboss CASCADE;
      DROP SCHEMA public CASCADE;
      CREATE SCHEMA public;
      GRANT ALL ON SCHEMA public TO public;
      GRANT ALL ON SCHEMA public TO CURRENT_USER;
    `);
  } finally {
    await sql.end({ timeout: 5 });
  }

  console.log("Schema dropped. Applying migrations…");
  await applyPendingMigrations(url);
  console.log(
    "Database reset complete. Sign out, clear site cookies, sign in again.",
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
