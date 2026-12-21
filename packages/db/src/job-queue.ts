import { sql } from "drizzle-orm";
import { fromDrizzle, PgBoss, type Queue } from "pg-boss";

import type { DrizzleDb } from "./postgres.ts";

type QueueDb = Pick<DrizzleDb, "execute">;

export const ASSESSMENT_QUEUE = "assessment";

export const ASSESSMENT_JOB_RETENTION_DAYS = 30;

/** A dead worker is caught sooner by the missed heartbeat. Retries back off from 30s. */
export const ASSESSMENT_QUEUE_OPTIONS = {
  retryLimit: 2,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 60 * 60,
  heartbeatSeconds: 15 * 60,
  deleteAfterSeconds: ASSESSMENT_JOB_RETENTION_DAYS * 24 * 60 * 60,
} satisfies Omit<Queue, "name" | "policy">;

/** postgres.js rejects the raw `Date` and object params pg-boss's Drizzle adapter passes (12.39). */
export function jobQueueDb(db: QueueDb) {
  const inner = fromDrizzle(db, sql);
  return {
    executeSql: (text: string, values?: unknown[]) =>
      inner.executeSql(
        text,
        values?.map((value) =>
          value instanceof Date
            ? value.toISOString()
            : value !== null &&
                typeof value === "object" &&
                !Array.isArray(value)
              ? JSON.stringify(value)
              : value,
        ),
      ),
  };
}

/** Never started: every call is a plain query on the app's connection, safe in a serverless function. */
export function createJobQueue(db: QueueDb): PgBoss {
  return new PgBoss({
    db: jobQueueDb(db),
    migrate: false,
    supervise: false,
    schedule: false,
    createSchema: false,
  });
}

export async function installJobQueue(db: QueueDb): Promise<void> {
  const boss = new PgBoss({
    db: jobQueueDb(db),
    supervise: false,
    schedule: false,
  });
  await boss.start();
  try {
    const existing = await boss.getQueue(ASSESSMENT_QUEUE);
    if (existing) {
      await boss.updateQueue(ASSESSMENT_QUEUE, ASSESSMENT_QUEUE_OPTIONS);
    } else {
      await boss.createQueue(ASSESSMENT_QUEUE, ASSESSMENT_QUEUE_OPTIONS);
    }
    // pg-boss indexes none of the job data; dashboard reads filter by project.
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS job_common_project_idx
        ON pgboss.job_common ((data->>'projectId'), created_on)
    `);
  } finally {
    await boss.stop({ graceful: false, close: false });
  }
}
