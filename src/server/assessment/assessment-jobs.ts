import "server-only";

import { createHash } from "node:crypto";

import {
  ASSESSMENT_JOB_TRIGGERS,
  type AssessmentJobTrigger,
} from "@complyloop/analysis-core/contract/assessment-jobs";
import { isOneOf } from "@complyloop/analysis-core/contract/literal-sets";
import { ASSESSMENT_QUEUE, createJobQueue } from "@complyloop/db/job-queue";
import {
  assessmentEnqueueLockKey,
  type DrizzleDb,
  getDrizzle,
  withNamedPostgresAdvisoryLock,
} from "@complyloop/db/postgres";
import {
  type AssessmentJobData,
  type AssessmentJobRow,
  countActiveAssessmentJobs,
  findAssessmentJobByAbsorbedKey,
  findAssessmentJobById,
  findNewestAssessmentJob,
  findOldestActiveAssessmentJob,
  findOldestQueuedAssessmentJob,
  listRecentAssessmentJobs,
  oldestQueuedAssessmentJobAge,
} from "@complyloop/db/repo/assessment-jobs";

import {
  type AssessmentJob,
  type AssessmentJobPayload,
  assessmentJobPayloadSchema,
} from "@/core/assessment/assessment-jobs";

import { redactSecrets } from "../redact";

export type { AssessmentJob };

export class AssessmentJobCancelledError extends Error {
  readonly jobId: string;
  constructor(jobId: string) {
    super(`Assessment job ${jobId} is no longer running.`);
    this.name = "AssessmentJobCancelledError";
    this.jobId = jobId;
  }
}

function parseJobTrigger(value: string): AssessmentJobTrigger {
  if (!isOneOf(ASSESSMENT_JOB_TRIGGERS, value)) {
    throw new Error(`Unexpected assessment job trigger: ${value}`);
  }
  return value;
}

function parseJobPayload(value: unknown): AssessmentJobPayload {
  const parsed = assessmentJobPayloadSchema.safeParse(
    isPlainObject(value) ? value : {},
  );
  return parsed.success ? parsed.data : {};
}

/** Fail closed: a corrupt payload must not degrade to `{}`, which scans as authoritative. */
export function isJobPayloadWellFormed(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (!isPlainObject(value)) return false;
  return assessmentJobPayloadSchema.safeParse(value).success;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function jobFromRow(row: AssessmentJobRow): AssessmentJob {
  return {
    id: row.id,
    projectId: row.projectId,
    status: row.status,
    trigger: parseJobTrigger(row.trigger),
    requestedByUserId: row.requestedByUserId ?? undefined,
    idempotencyKey: row.idempotencyKey ?? undefined,
    payload: parseJobPayload(row.payload),
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    availableAt: row.availableAt,
    startedAt: row.startedAt ?? undefined,
    leaseExpiresAt: row.leaseExpiresAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    error: row.error ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The idempotency key fixes the job id, so a redelivery finds its job. */
function jobIdForKey(key: string): string {
  const hex = createHash("sha256").update(`assessment:${key}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

async function readJob(drizzle: DrizzleDb, id: string): Promise<AssessmentJob> {
  const row = await findAssessmentJobById(drizzle, id);
  if (!row) throw new Error(`Assessment job ${id} vanished after enqueue.`);
  return jobFromRow(row);
}

export interface EnqueueAssessmentJobInput {
  projectId: string;
  trigger: AssessmentJobTrigger;
  requestedByUserId?: string | null;
  idempotencyKey?: string;
  payload?: AssessmentJobPayload;
}

export async function enqueueAssessmentJob(
  input: EnqueueAssessmentJobInput,
  db?: DrizzleDb,
): Promise<AssessmentJob> {
  return withNamedPostgresAdvisoryLock(
    db ?? (await getDrizzle()),
    assessmentEnqueueLockKey(input.projectId),
    (tx) => enqueueLocked(tx, input),
  );
}

async function enqueueLocked(
  drizzle: DrizzleDb,
  input: EnqueueAssessmentJobInput,
): Promise<AssessmentJob> {
  const queue = createJobQueue(drizzle);
  const keyedId = input.idempotencyKey
    ? jobIdForKey(input.idempotencyKey)
    : undefined;
  if (keyedId && input.idempotencyKey) {
    // A delivery folded into another job has no row of its own: find it by the keys that job absorbed.
    const existing =
      (await findAssessmentJobById(drizzle, keyedId)) ??
      (await findAssessmentJobByAbsorbedKey(
        drizzle,
        input.projectId,
        input.idempotencyKey,
      ));
    if (existing) return jobFromRow(existing);
  }

  // Coalesce rapid pushes: refresh a still-queued webhook job in place (newest ref wins).
  if (input.trigger === "webhook") {
    const pending = await findOldestQueuedAssessmentJob(
      drizzle,
      input.projectId,
      "webhook",
    );
    if (pending) {
      const pendingPayload = parseJobPayload(pending.payload);
      const oldRef = pendingPayload.ref;
      const newRef = input.payload?.ref;
      const seen = new Set<string>([
        ...(pendingPayload.supersededRefs ?? []),
        ...(input.payload?.supersededRefs ?? []),
      ]);
      if (oldRef && newRef && oldRef !== newRef) seen.add(oldRef);
      const mergedPayload: AssessmentJobPayload = {
        ...pendingPayload,
        ...(input.payload ?? {}),
      };
      if (seen.size > 0) mergedPayload.supersededRefs = [...seen];
      if (
        mergedPayload.deployedSha &&
        mergedPayload.deployedSha !== mergedPayload.ref
      ) {
        delete mergedPayload.deployedSha;
      }
      const data: AssessmentJobData = {
        projectId: pending.projectId,
        trigger: pending.trigger,
        requestedByUserId: pending.requestedByUserId,
        idempotencyKey: pending.idempotencyKey,
        absorbedKeys: input.idempotencyKey
          ? [...pending.absorbedKeys, input.idempotencyKey]
          : pending.absorbedKeys,
        requestedAt: new Date().toISOString(),
        payload: mergedPayload,
      };
      const { updated } = await queue.update(ASSESSMENT_QUEUE, data, {
        id: pending.id,
      });
      if (updated > 0) return readJob(drizzle, pending.id);
    }
  }
  if (input.trigger === "manual") {
    const pendingManual = await findOldestQueuedAssessmentJob(
      drizzle,
      input.projectId,
      "manual",
    );
    if (pendingManual) return jobFromRow(pendingManual);
  }

  const data: AssessmentJobData = {
    projectId: input.projectId,
    trigger: input.trigger,
    requestedByUserId: input.requestedByUserId ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    requestedAt: new Date().toISOString(),
    payload: { ...(input.payload ?? {}) },
  };
  const id = await queue.send(ASSESSMENT_QUEUE, data, {
    ...(keyedId ? { id: keyedId } : {}),
    group: { id: input.projectId },
  });
  return readJob(drizzle, id ?? keyedId ?? "");
}

export async function superviseAssessmentQueue(): Promise<void> {
  await createJobQueue(await getDrizzle()).supervise(ASSESSMENT_QUEUE);
}

export async function recentAssessmentJobsForProject(
  projectId: string,
  limit = 5,
): Promise<AssessmentJob[]> {
  const rows = await listRecentAssessmentJobs(
    await getDrizzle(),
    projectId,
    limit,
  );
  return rows.map(jobFromRow);
}

/** Never forward `payload`: it carries live site URLs with tokens, refs and idempotency keys. */
export function publicAssessmentJobView(job: AssessmentJob): AssessmentJob {
  return {
    id: job.id,
    projectId: job.projectId,
    status: job.status,
    trigger: job.trigger,
    payload: job.payload.stage ? { stage: job.payload.stage } : {},
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    availableAt: job.availableAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.completedAt ? { completedAt: job.completedAt } : {}),
    ...(job.error ? { error: redactSecrets(job.error).slice(0, 500) } : {}),
  };
}

/** Drops deployments of commits a newer push replaced: auditing them re-derives from stale code. */
export async function latestWebhookJobRef(
  projectId: string,
  db?: DrizzleDb,
): Promise<string | null> {
  const row = await findNewestAssessmentJob(
    db ?? (await getDrizzle()),
    projectId,
    "webhook",
  );
  return row ? (parseJobPayload(row.payload).ref ?? null) : null;
}

export async function activeAssessmentJobForProject(
  projectId: string,
  db?: DrizzleDb,
): Promise<AssessmentJob | null> {
  const row = await findOldestActiveAssessmentJob(
    db ?? (await getDrizzle()),
    projectId,
  );
  return row ? jobFromRow(row) : null;
}

export interface CancelAssessmentJobInput {
  projectId: string;
  jobId: string;
}

/** Project-scoped: a job from another project is never touched. */
export async function cancelAssessmentJob(
  input: CancelAssessmentJobInput,
  db?: DrizzleDb,
): Promise<AssessmentJob | null> {
  const drizzle = db ?? (await getDrizzle());
  const row = await findAssessmentJobById(drizzle, input.jobId);
  if (
    !row ||
    row.projectId !== input.projectId ||
    (row.status !== "queued" && row.status !== "running")
  ) {
    return null;
  }
  const { affected } = await createJobQueue(drizzle).cancel(
    ASSESSMENT_QUEUE,
    row.id,
  );
  return affected > 0 ? readJob(drizzle, row.id) : null;
}

export async function queuedAssessmentJobCount(): Promise<number> {
  return countActiveAssessmentJobs(await getDrizzle());
}

/**
 * `running` is excluded: long scans age legitimately. A single stuck job has no depth signal,
 * so `ops:check` alerts on its age.
 */
export async function oldestQueuedAssessmentJobAgeMs(): Promise<number | null> {
  return oldestQueuedAssessmentJobAge(await getDrizzle());
}
