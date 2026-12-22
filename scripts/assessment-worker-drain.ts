#!/usr/bin/env tsx
/**
 * GitHub Actions executor: claim + run queued assessment jobs in batches
 * until the queue is idle or the wall-clock budget (`ASSESSMENT_WORKER_MAX_MS`,
 * default 20 min) runs out. `ASSESSMENT_WORKER_LIMIT` is the per-batch claim
 * size, not a total.
 *
 * Run with `npm run worker:drain` (builds the esbuild bundle, then plain
 * Node — see `scripts/build-worker.mjs` for why tsx cannot drive it).
 * Per-job failures (including retries) are recorded in Postgres and
 * reported to Sentry by the worker itself; this script exits non-zero only
 * when the batch itself crashes (DB down, missing env) so the workflow run
 * reflects infra health, not assessment outcomes.
 *
 * Always tears down (browser + DB pool) and exits explicitly: without this
 * the process survives the batch on open handles and the workflow hangs
 * until the job timeout.
 */
import path from "node:path";

import * as Sentry from "@sentry/nextjs";

import { sentryInitOptions } from "../src/sentry/init";
import { drainUntilIdle } from "../src/server/assessment/assessment-drain";
import { releaseInFlightAssessmentJobs } from "../src/server/assessment/assessment-job-lease";
import { ASSESSMENT_DRAIN_DEFAULTS } from "../src/server/assessment/assessment-scheduler";
import { closeAssessmentWorker } from "../src/server/assessment/assessment-worker";
import { loadLocalEnv } from "./env";

function numeric(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export async function main(): Promise<void> {
  // Local-only env files; never override the runner's secrets (dotenv does
  // not override by default, and this stays inside main so importing this
  // module — e.g. in tests — has no env side effects).
  loadLocalEnv();
  Sentry.init(sentryInitOptions(process.env.SENTRY_DSN));
  const missing = [
    "DATABASE_URL",
    "GITHUB_APP_ID",
    "GITHUB_APP_PRIVATE_KEY",
  ].filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Missing required env: ${missing.join(", ")}.`);
  }
  if (!process.env.AI_KEYS_ENCRYPTION_KEY?.trim()) {
    console.warn(
      "[warning] AI_KEYS_ENCRYPTION_KEY is unset: AI requirement reviews will fail.",
    );
  }
  const limit = numeric(
    "ASSESSMENT_WORKER_LIMIT",
    ASSESSMENT_DRAIN_DEFAULTS.limit,
  );
  const concurrency = numeric(
    "ASSESSMENT_WORKER_CONCURRENCY",
    ASSESSMENT_DRAIN_DEFAULTS.concurrency,
  );
  const maxMs = numeric(
    "ASSESSMENT_WORKER_MAX_MS",
    ASSESSMENT_DRAIN_DEFAULTS.maxMs,
  );

  const startedAt = Date.now();
  const { results, batches, budgetExhausted } = await drainUntilIdle({
    limit,
    concurrency,
    maxMs,
  });

  const byKind: Record<string, number> = {};
  for (const result of results) {
    byKind[result.kind] = (byKind[result.kind] ?? 0) + 1;
  }
  console.info(
    JSON.stringify({
      status: "worker batch finished",
      limit,
      concurrency,
      maxMs,
      batches,
      budgetExhausted,
      ...byKind,
      ms: Date.now() - startedAt,
      at: new Date().toISOString(),
    }),
  );
}

async function shutdown(code: number): Promise<never> {
  await closeAssessmentWorker();
  await Sentry.flush(2_000);
  process.exit(code);
}

/**
 * Basename — not `import.meta.url`, which is void in the bundled worker.
 * Lets tests import `main` without executing the batch.
 */
function isDirectRun(): boolean {
  const entry = process.argv[1] ? path.basename(process.argv[1]) : "";
  return entry.startsWith("assessment-worker-drain");
}

let crashing = false;

/**
 * Hands claimed jobs back first, or they look `running` until the 15-minute heartbeat lapses.
 * Bounded: Actions kills the process about 10 s after its first signal.
 */
async function crash(error: unknown): Promise<void> {
  if (crashing) return;
  crashing = true;
  console.error(error);
  Sentry.captureException(error);
  const reason = `Worker crashed: ${error instanceof Error ? error.message : String(error)}`;
  await Promise.race([
    releaseInFlightAssessmentJobs(reason).catch(() => 0),
    new Promise((resolve) => setTimeout(resolve, 4_000)),
  ]);
  await Sentry.flush(1_500);
  process.exit(1);
}

if (isDirectRun()) {
  process.on("unhandledRejection", (error) => void crash(error));
  process.on("uncaughtException", (error) => void crash(error));
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => void crash(new Error(`Received ${signal}`)));
  }
  main().then(
    () => shutdown(0),
    async (error: unknown) => {
      console.error(error);
      Sentry.captureException(error);
      await shutdown(1);
    },
  );
}
