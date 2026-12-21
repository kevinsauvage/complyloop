import "server-only";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import {
  acquireNamedPostgresAdvisoryLock,
  type DrizzleDb,
  getDrizzle,
  orgAiWriteLockKey,
} from "@complyloop/db/postgres";
import { listMembershipsForOrgs } from "@complyloop/db/repo/orgs";

import { getSession } from "../auth-session";
import { assertOrgPermission } from "../workspace/project-visibility";

export interface OrgAiWriteContext {
  tx: DrizzleDb;
  userId: string;
  actor: string;
}

/**
 * Org-scoped lock, unlike `withOrgWrite`: two admins may edit one org's AI settings at once.
 * Provider validation runs before this: never hold a transaction across an API call.
 */
export async function withOrgAiWrite<T>(
  orgId: string,
  fn: (ctx: OrgAiWriteContext) => Promise<T>,
): Promise<T> {
  const session = await getSession();
  const userId = session?.user?.id ?? null;
  if (!userId) throw new PublicError("Sign in to continue.");
  const actor = session?.user?.login ?? userId;

  const drizzle = await getDrizzle();
  return drizzle.transaction(async (tx) => {
    await acquireNamedPostgresAdvisoryLock(tx, orgAiWriteLockKey(orgId));
    const memberships = await listMembershipsForOrgs(tx, [orgId]);
    assertOrgPermission(memberships, userId, orgId, "org.manage_ai");
    return fn({ tx, userId, actor });
  });
}
