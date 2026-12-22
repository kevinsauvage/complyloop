import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import type {
  Organization,
  OrgMembership,
} from "@complyloop/analysis-core/contract/project-types";

import { isUniqueViolation } from "../pg-errors.ts";
import type { DrizzleDb } from "../postgres.ts";
import {
  acquireNamedPostgresAdvisoryLock,
  orgMembersLockKey,
  orgWriteLockKey,
  withNamedPostgresAdvisoryLock,
} from "../postgres.ts";
import { memberships, organizations } from "../schema.ts";
import { membershipToRow, organizationToRow } from "./mappers.ts";

export function slugifyOrgName(input: string): string {
  const cleaned = input
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : "org";
}

export function nextUniqueSlug(
  base: string,
  taken: ReadonlySet<string>,
): string {
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

export async function listOrgIdsForUser(
  drizzle: DrizzleDb,
  userId: string | null,
): Promise<string[]> {
  if (!userId) return [];
  const rows = await drizzle
    .select({ orgId: memberships.orgId })
    .from(memberships)
    .where(
      or(
        eq(memberships.userId, userId),
        and(eq(memberships.githubUserId, userId), isNull(memberships.userId)),
      ),
    );
  return [...new Set(rows.map((row) => row.orgId))];
}

async function isPersonalOrgProvisioned(
  drizzle: DrizzleDb,
  userId: string,
): Promise<boolean> {
  const rows = await drizzle
    .select({
      owned: sql<
        boolean | null
      >`bool_or(${memberships.userId} = ${userId} AND ${memberships.role} = 'owner')`,
      unclaimed: sql<
        boolean | null
      >`bool_or(${memberships.githubUserId} = ${userId} AND ${memberships.userId} IS NULL)`,
    })
    .from(memberships)
    .where(
      or(
        eq(memberships.userId, userId),
        and(eq(memberships.githubUserId, userId), isNull(memberships.userId)),
      ),
    );
  const row = rows[0];
  return row?.owned === true && row?.unclaimed !== true;
}

/** `organizations_slug_uidx` is global and the caller sees only its tenancy, so the slug is allocated here. */
export async function insertOrganization(
  tx: DrizzleDb,
  org: Organization,
): Promise<Organization> {
  const persisted = { ...org, slug: await allocateOrgSlug(tx, org.slug) };
  await tx.insert(organizations).values(organizationToRow(persisted));
  return persisted;
}

export async function deleteOrganizationRow(
  tx: DrizzleDb,
  orgId: string,
): Promise<void> {
  await tx.delete(organizations).where(eq(organizations.id, orgId));
}

export async function insertMembership(
  tx: DrizzleDb,
  membership: OrgMembership,
): Promise<void> {
  await tx.insert(memberships).values(membershipToRow(membership));
}

export async function upsertMembership(
  tx: DrizzleDb,
  membership: OrgMembership,
): Promise<void> {
  try {
    await upsertMembershipById(tx, membership);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Concurrent writes for one login use different ids and hit 23505: converge onto the winning row.
    // A claimed userId is never replaced: login recycling must not transfer a membership.
    const winner = await findMembershipByOrgLogin(
      tx,
      membership.orgId,
      membership.githubLogin,
    );
    if (!winner || winner.id === membership.id) throw error;
    // Never rewrite another account's row from a racing write.
    if (
      winner.userId &&
      membership.userId &&
      winner.userId !== membership.userId
    ) {
      throw error;
    }
    await upsertMembershipById(tx, {
      ...winner,
      role: membership.role,
      userId: winner.userId ?? membership.userId,
      githubLogin: membership.githubLogin,
      githubUserId: winner.githubUserId ?? membership.githubUserId,
    });
  }
}

async function upsertMembershipById(
  tx: DrizzleDb,
  membership: OrgMembership,
): Promise<void> {
  await tx
    .insert(memberships)
    .values(membershipToRow(membership))
    .onConflictDoUpdate({
      target: memberships.id,
      set: {
        orgId: sql`excluded.org_id`,
        userId: sql`excluded.user_id`,
        githubLogin: sql`excluded.github_login`,
        githubUserId: sql`excluded.github_user_id`,
        role: sql`excluded.role`,
        payload: sql`excluded.payload`,
      },
    });
}

/** Never an upsert: that would bring back a member removed meanwhile. */
export async function updateMembershipRole(
  tx: DrizzleDb,
  membership: OrgMembership,
): Promise<boolean> {
  const { role, payload } = membershipToRow(membership);
  const updated = await tx
    .update(memberships)
    .set({ role, payload })
    .where(eq(memberships.id, membership.id))
    .returning({ id: memberships.id });
  return updated.length > 0;
}

async function findMembershipByOrgLogin(
  tx: DrizzleDb,
  orgId: string,
  githubLogin: string,
): Promise<OrgMembership | undefined> {
  const login = githubLogin.trim().toLowerCase();
  if (!login) return undefined;
  const rows = await tx
    .select()
    .from(memberships)
    .where(
      and(
        eq(memberships.orgId, orgId),
        sql`lower(${memberships.githubLogin}) = ${login}`,
      ),
    )
    .limit(1);
  return rows[0]?.payload;
}

export async function deleteMembership(
  tx: DrizzleDb,
  membershipId: string,
): Promise<void> {
  await tx.delete(memberships).where(eq(memberships.id, membershipId));
}

export async function listOrganizationsForUser(
  drizzle: DrizzleDb,
  orgIds: readonly string[],
): Promise<Organization[]> {
  if (orgIds.length === 0) return [];
  const rows = await drizzle
    .select()
    .from(organizations)
    .where(inArray(organizations.id, [...orgIds]));
  return rows.map((row) => row.payload);
}

export async function listMembershipsForOrgs(
  drizzle: DrizzleDb,
  orgIds: readonly string[],
): Promise<OrgMembership[]> {
  if (orgIds.length === 0) return [];
  const rows = await drizzle
    .select()
    .from(memberships)
    .where(inArray(memberships.orgId, [...orgIds]));
  return rows.map((row) => row.payload);
}

export const PENDING_INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** True for unclaimed invite rows past the TTL. Fail-open on bad dates. */
export function isUnclaimedInviteExpired(
  payload: OrgMembership,
  nowMs: number = Date.now(),
): boolean {
  if (payload.userId) return false;
  const created = Date.parse(payload.createdAt);
  if (!Number.isFinite(created)) return false;
  return nowMs - created > PENDING_INVITE_TTL_MS;
}

/** Matched by GitHub numeric id, never login: GitHub recycles logins. */
export async function claimMembershipsForUser(
  tx: DrizzleDb,
  userId: string,
  githubLogin: string,
): Promise<boolean> {
  const unclaimed = and(
    eq(memberships.githubUserId, userId),
    isNull(memberships.userId),
  );
  const invites = await tx
    .select({ orgId: memberships.orgId })
    .from(memberships)
    .where(unclaimed);
  // Re-read under each org's lock, or claiming would bring back an invite revoked meanwhile.
  for (const orgId of [...new Set(invites.map((row) => row.orgId))].sort()) {
    await acquireNamedPostgresAdvisoryLock(tx, orgMembersLockKey(orgId));
  }
  const rows = await tx
    .select()
    .from(memberships)
    .where(
      and(
        unclaimed,
        inArray(
          memberships.orgId,
          invites.map((row) => row.orgId),
        ),
      ),
    );
  let changed = false;
  for (const row of rows) {
    // Stale invites are pruned instead of granting a months-old role.
    if (isUnclaimedInviteExpired(row.payload, Date.now())) {
      await deleteMembership(tx, row.payload.id);
      changed = true;
      continue;
    }
    const login = githubLogin.trim().toLowerCase();
    await upsertMembership(tx, {
      ...row.payload,
      userId,
      ...(login ? { githubLogin: login } : {}),
    });
    changed = true;
  }
  return changed;
}

async function allocateOrgSlug(
  drizzle: DrizzleDb,
  base: string,
): Promise<string> {
  const rows = await drizzle
    .select({ slug: organizations.slug })
    .from(organizations)
    .where(
      or(
        eq(organizations.slug, base),
        sql`${organizations.slug} LIKE ${`${base}-%`}`,
      ),
    );
  return nextUniqueSlug(base, new Set(rows.map((row) => row.slug)));
}

async function userOwnsOrg(
  drizzle: DrizzleDb,
  userId: string,
): Promise<boolean> {
  const rows = await drizzle
    .select({ orgId: memberships.orgId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.role, "owner")))
    .limit(1);
  return rows.length > 0;
}

/** Runs under the user's org-write lock, or concurrent first sign-ins insert duplicate personal orgs. */
export async function provisionPersonalOrg(
  drizzle: DrizzleDb,
  userId: string,
  githubLogin: string,
): Promise<{ created: boolean }> {
  // Every signed-in page load calls this: answer the common case without a transaction or lock.
  if (await isPersonalOrgProvisioned(drizzle, userId)) {
    return { created: false };
  }
  return withNamedPostgresAdvisoryLock(
    drizzle,
    orgWriteLockKey(userId),
    async (tx) => {
      if (await isPersonalOrgProvisioned(tx, userId)) {
        return { created: false };
      }

      await claimMembershipsForUser(tx, userId, githubLogin);

      if (await userOwnsOrg(tx, userId)) {
        return { created: false };
      }

      const label = githubLogin.trim() || userId.slice(0, 8);
      const now = new Date().toISOString();
      const org: Organization = {
        id: crypto.randomUUID(),
        name: `${label}'s workspace`,
        slug: slugifyOrgName(label),
        createdAt: now,
      };
      const membership: OrgMembership = {
        id: crypto.randomUUID(),
        orgId: org.id,
        role: "owner",
        userId,
        githubLogin: label,
        createdAt: now,
      };

      await insertOrganization(tx, org);
      await insertMembership(tx, membership);
      return { created: true };
    },
  );
}
