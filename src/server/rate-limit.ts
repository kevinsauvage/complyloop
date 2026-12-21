import "server-only";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import {
  type DrizzleDb,
  getDrizzle,
  withNamedPostgresAdvisoryLock,
} from "@complyloop/db/postgres";
import {
  pruneRateLimitBuckets as pruneBuckets,
  tryConsumeRateLimitSlot,
} from "@complyloop/db/repo/rate-limit";

export class RateLimitError extends PublicError {
  constructor(message = "Too many requests. Try again shortly.") {
    super(message, "rate_limit");
    this.name = "RateLimitError";
  }
}

/**
 * The advisory lock serializes window resets; the conditional UPDATE cannot undercount.
 * Pass `db` inside a transaction or three concurrent actions deadlock the pool. Lock order is
 * always project → rate-limit; a failed action refunds its slot.
 */
export async function assertRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  db?: DrizzleDb,
): Promise<void> {
  const drizzle = db ?? (await getDrizzle());
  const consumed = await withNamedPostgresAdvisoryLock(
    drizzle,
    `rate-limit:${key}`,
    async (tx) => tryConsumeRateLimitSlot(tx, key, limit, windowMs),
  );
  if (!consumed) throw new RateLimitError();
}

export async function pruneRateLimitBuckets(
  maxAgeMs = 86_400_000,
): Promise<number> {
  return pruneBuckets(await getDrizzle(), maxAgeMs);
}

export function assertConnectRateLimit(userId: string): Promise<void> {
  return assertRateLimit(`connect:${userId}`, 10, 60_000);
}

export function assertAssessRateLimit(
  userId: string,
  db?: DrizzleDb,
): Promise<void> {
  return assertRateLimit(`assess:${userId}`, 6, 60_000, db);
}

export function assertAiRateLimit(userId: string): Promise<void> {
  return assertRateLimit(`ai:${userId}`, 20, 60_000);
}

/** Per org too, so a team cannot multiply the per-user limit. */
export function assertAiOrgRateLimit(orgId: string): Promise<void> {
  return assertRateLimit(`ai-org:${orgId}`, 40, 60_000);
}

export function assertRemediationRateLimit(
  userId: string,
  db?: DrizzleDb,
): Promise<void> {
  return assertRateLimit(`remediation:${userId}`, 30, 60_000, db);
}

export function assertRequirementsRateLimit(
  userId: string,
  db?: DrizzleDb,
): Promise<void> {
  return assertRateLimit(`requirements:${userId}`, 30, 60_000, db);
}

export function assertRuntimeAuditRateLimit(
  userId: string,
  db?: DrizzleDb,
): Promise<void> {
  return assertRateLimit(`runtime-audit:${userId}`, 20, 60_000, db);
}

export function assertOrgCreateRateLimit(userId: string): Promise<void> {
  return assertRateLimit(`org-create:${userId}`, 5, 3_600_000);
}

export function assertOrgInviteRateLimit(userId: string): Promise<void> {
  return assertRateLimit(`org-invite:${userId}`, 20, 60_000);
}

export function assertExportRateLimit(userId: string): Promise<void> {
  return assertRateLimit(`export:${userId}`, 10, 60_000);
}

export function assertPrRateLimit(userId: string): Promise<void> {
  return assertRateLimit(`pr:${userId}`, 10, 3_600_000);
}

export function assertReposRateLimit(userId: string): Promise<void> {
  return assertRateLimit(`repos:${userId}`, 30, 60_000);
}

export function assertJobPollRateLimit(userId: string): Promise<void> {
  return assertRateLimit(`job-poll:${userId}`, 60, 60_000);
}

export function assertAiReviewRateLimit(
  userId: string,
  db?: DrizzleDb,
): Promise<void> {
  return assertRateLimit(`ai-review:${userId}`, 20, 60_000, db);
}
