import "server-only";

import {
  acquireNamedPostgresAdvisoryLock,
  type DrizzleDb,
  getDrizzle,
  projectWriteLockKey,
} from "@complyloop/db/postgres";
import type { WorkspaceSlice } from "@complyloop/db/types";
import { loadProjectAssessmentDb } from "@complyloop/db/workspace-load";

export async function loadProjectDb(
  projectId: string,
): Promise<WorkspaceSlice> {
  return loadProjectAssessmentDb(await getDrizzle(), projectId);
}

/** Does not re-authorize after taking the lock: callers must check access first. */
export async function withProjectLockForWorker<T>(
  projectId: string,
  fn: (tx: DrizzleDb) => Promise<T>,
): Promise<T> {
  const drizzle = await getDrizzle();
  return drizzle.transaction(async (tx) => {
    await acquireNamedPostgresAdvisoryLock(tx, projectWriteLockKey(projectId));
    return fn(tx);
  });
}
