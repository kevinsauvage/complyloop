#!/usr/bin/env tsx
/** Fails a deployment/cron check when production operational prerequisites drift. */
import fs from "node:fs";
import path from "node:path";

import { sql } from "drizzle-orm";

import { getDrizzle } from "@complyloop/db/postgres";
import { countOrgAiSettings } from "@complyloop/db/repo/org-ai-settings";

import { isSecretBoxConfigured } from "../src/server/ai/secret-box";
import {
  oldestQueuedAssessmentJobAgeMs,
  queuedAssessmentJobCount,
} from "../src/server/assessment/assessment-jobs";
import { migrationDrift } from "../src/server/ops-migrations";
import {
  DEFAULT_OPS_THRESHOLDS,
  evaluateOpsStatus,
  evidenceBytesFromMb,
  PIPELINE_TABLES,
  type PipelineTable,
} from "../src/server/ops-thresholds";
import { loadLocalEnv } from "./env";

loadLocalEnv();

/** Without one of these, assessments stop or wait silently. */
const REQUIRED_PROD_ENV = [
  "AUTH_SECRET",
  "AUTH_URL",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_WEBHOOK_SECRET",
  "GH_WORKER_DISPATCH_TOKEN",
] as const;

const OPTIONAL_PROD_ENV = ["SENTRY_DSN"] as const;

/** The scheduled workflow has only `DATABASE_URL`, so it opts out of the env audit. */
const checkProdEnv =
  process.env.NODE_ENV === "production" &&
  process.env.OPS_CHECK_PROD_ENV !== "0";

function required(name: string): string | null {
  return process.env[name]?.trim() ? null : `${name} is required.`;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : NaN;
}

function localMigrationFiles(): string[] {
  return fs
    .readdirSync(path.join(process.cwd(), "drizzle"))
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

/** None when the table is missing: a database never migrated is drift. */
async function appliedMigrationIds(
  drizzle: Awaited<ReturnType<typeof getDrizzle>>,
): Promise<string[]> {
  const [table] = (await drizzle.execute(sql`
    SELECT to_regclass('_complyloop_migrations') IS NOT NULL AS present
  `)) as Array<{ present: unknown }>;
  if (!table?.present) return [];
  const rows = (await drizzle.execute(sql`
    SELECT id FROM "_complyloop_migrations" ORDER BY id
  `)) as Array<{ id: unknown }>;
  return rows.map((row) => String(row.id));
}

async function main(): Promise<void> {
  const dbMissing = required("DATABASE_URL");
  if (dbMissing) throw new Error(dbMissing);
  const envFailures = checkProdEnv
    ? REQUIRED_PROD_ENV.map((name) => required(name)).filter(
        (failure): failure is string => Boolean(failure),
      )
    : [];
  const envWarnings = checkProdEnv
    ? OPTIONAL_PROD_ENV.map((name) => required(name)).filter(
        (failure): failure is string => Boolean(failure),
      )
    : [];

  const drizzle = await getDrizzle();
  await drizzle.execute(sql`SELECT 1`);
  const drift = migrationDrift(
    localMigrationFiles(),
    await appliedMigrationIds(drizzle),
  );
  const queuedJobs = await queuedAssessmentJobCount();
  const oldestQueuedJobAgeMs = await oldestQueuedAssessmentJobAgeMs();
  // Missing table: report drift, not a raw SQL error.
  const [aiTable] = (await drizzle.execute(sql`
    SELECT to_regclass('org_ai_settings') IS NOT NULL AS present
  `)) as Array<{ present: unknown }>;
  const aiSettingsRows = aiTable?.present
    ? await countOrgAiSettings(drizzle)
    : 0;
  const aiKeyConfigured = isSecretBoxConfigured();
  if (checkProdEnv && aiSettingsRows > 0 && !aiKeyConfigured) {
    envFailures.push(
      "AI_KEYS_ENCRYPTION_KEY is required (and must be a 32-byte base64 key) because org_ai_settings rows exist.",
    );
  }

  // No COUNT(*) on tables that only grow. A missing table gives NaN, which fails the check.
  const sizeRows = (await drizzle.execute(sql`
    SELECT relname,
           pg_total_relation_size(oid)::text AS bytes,
           reltuples::bigint::text AS rows_estimate
      FROM pg_class
     WHERE relnamespace = current_schema()::regnamespace
       AND relname IN (
         'evidence', 'assessments', 'assessment_job_events'
       )
  `)) as Array<{
    relname: unknown;
    bytes: unknown;
    rows_estimate: unknown;
  }>;
  const sizes = new Map(
    sizeRows.map((row) => [
      String(row.relname),
      { bytes: toNumber(row.bytes), rows: toNumber(row.rows_estimate) },
    ]),
  );
  const evidenceBytes = sizes.get("evidence")?.bytes ?? NaN;
  const evidenceRowsEstimate = sizes.get("evidence")?.rows ?? NaN;
  const pipelineTableBytes: Partial<Record<PipelineTable, number>> = {};
  for (const table of PIPELINE_TABLES) {
    pipelineTableBytes[table] = sizes.get(table)?.bytes ?? NaN;
  }

  const thresholds = {
    maxQueuedJobs: positiveInt(
      process.env.OPS_MAX_QUEUED_JOBS,
      DEFAULT_OPS_THRESHOLDS.maxQueuedJobs,
    ),
    maxQueuedJobAgeMs:
      positiveInt(
        process.env.OPS_MAX_QUEUED_AGE_MINUTES,
        DEFAULT_OPS_THRESHOLDS.maxQueuedJobAgeMs / 60_000,
      ) * 60_000,
    maxEvidenceBytes: evidenceBytesFromMb(
      positiveInt(
        process.env.OPS_MAX_EVIDENCE_MB,
        DEFAULT_OPS_THRESHOLDS.maxEvidenceBytes / 1024 / 1024,
      ),
    ),
    maxPipelineTableBytes: evidenceBytesFromMb(
      positiveInt(
        process.env.OPS_MAX_PIPELINE_TABLE_MB,
        DEFAULT_OPS_THRESHOLDS.maxPipelineTableBytes / 1024 / 1024,
      ),
    ),
  };
  const evaluation = evaluateOpsStatus(
    {
      queuedJobs,
      oldestQueuedJobAgeMs,
      evidenceBytes,
      evidenceRowsEstimate,
      pipelineTableBytes,
    },
    thresholds,
  );

  console.info(
    JSON.stringify({
      status:
        evaluation.ok && envFailures.length === 0 && drift.pending.length === 0
          ? "ok"
          : "failing",
      queuedJobs,
      oldestQueuedJobAgeMs,
      evidenceBytes,
      evidenceRowsEstimate,
      pipelineTableBytes,
      aiSettingsRows,
      aiKeyConfigured,
      thresholds,
      envFailures,
      envWarnings,
      pendingMigrations: drift.pending,
      unknownMigrations: drift.unknown,
      at: new Date().toISOString(),
    }),
  );
  if (envWarnings.length > 0) {
    console.warn(`optional prod env unset: ${envWarnings.join(" ")}`);
  }
  if (drift.unknown.length > 0) {
    console.warn(
      `database is ahead of this checkout (applied but not in drizzle/): ${drift.unknown.join(" ")}`,
    );
  }
  if (envFailures.length > 0) {
    throw new Error(`required prod env missing: ${envFailures.join(" ")}`);
  }
  // Otherwise this shows up as a 500 on a page.
  if (drift.pending.length > 0) {
    throw new Error(
      `pending migrations not applied to this database: ${drift.pending.join(" ")} — run \`npm run db:migrate\` against it.`,
    );
  }
  if (!evaluation.ok) throw new Error(evaluation.failures.join(" "));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
