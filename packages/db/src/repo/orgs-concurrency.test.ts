import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import type { OrgMembership } from "@complyloop/analysis-core/contract/project-types";

import {
  closeDrizzle,
  getDrizzle,
  orgMembersLockKey,
  orgWriteLockKey,
  withNamedPostgresAdvisoryLock,
} from "../postgres.ts";
import {
  deleteMembership,
  insertOrganization,
  listOrgIdsForUser,
  provisionPersonalOrg,
  updateMembershipRole,
  upsertMembership,
} from "./orgs.ts";

/** Opt-in: needs a migrated Postgres (`DATABASE_URL`). Run via `npm run test:db`. */
const enabled = Boolean(process.env.DATABASE_URL?.trim());

function invite(
  orgId: string,
  suffix: string,
  idSuffix: string,
  role: OrgMembership["role"] = "member",
): OrgMembership {
  return {
    id: `mem-${suffix}-${idSuffix}`,
    orgId,
    role,
    githubLogin: `Invitee-${suffix}`,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

describe.skipIf(!enabled)("membership and provisioning concurrency", () => {
  afterAll(async () => {
    await closeDrizzle();
  });

  it("allocates a free slug when another tenant already owns the base", async () => {
    const drizzle = await getDrizzle();
    const base = `taken-${Date.now()}`;
    const foreignId = `org-foreign-${base}`;
    const ownId = `org-own-${base}`;
    await drizzle.execute(sql`
      INSERT INTO organizations (id, slug, payload)
      VALUES (${foreignId}, ${base}, '{}'::jsonb)
    `);

    try {
      const persisted = await insertOrganization(drizzle, {
        id: ownId,
        name: "Taken",
        slug: base,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      expect(persisted.slug).toBe(`${base}-2`);
    } finally {
      await drizzle.execute(
        sql`DELETE FROM organizations WHERE id IN (${foreignId}, ${ownId})`,
      );
    }
  });

  it("claims an invite by GitHub id, never by a reused login", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-bind`;
    const orgId = `org-${suffix}`;
    const inviteeId = `gh-${suffix}`;
    await drizzle.execute(sql`
      INSERT INTO organizations (id, slug, payload)
      VALUES (${orgId}, ${`slug-${suffix}`}, '{}'::jsonb)
    `);
    await upsertMembership(drizzle, {
      id: `mem-${suffix}`,
      orgId,
      role: "member",
      githubLogin: `taken-${suffix}`,
      githubUserId: inviteeId,
      createdAt: new Date().toISOString(),
    });

    try {
      // Whoever holds the login later is another account: nothing to see.
      expect(
        await listOrgIdsForUser(drizzle, `gh-other-${suffix}`),
      ).not.toContain(orgId);

      // The invitee, renamed since, claims it on sign-in.
      await provisionPersonalOrg(drizzle, inviteeId, `Renamed-${suffix}`);
      expect(await listOrgIdsForUser(drizzle, inviteeId)).toContain(orgId);
      const [row] = await drizzle.execute<{
        user_id: string;
        github_login: string;
      }>(sql`
        SELECT user_id, github_login FROM memberships WHERE id = ${`mem-${suffix}`}
      `);
      expect(row).toEqual({
        user_id: inviteeId,
        github_login: `renamed-${suffix}`,
      });
    } finally {
      await drizzle.execute(sql`
        DELETE FROM organizations
        WHERE id = ${orgId}
           OR id IN (SELECT org_id FROM memberships WHERE user_id = ${inviteeId})
      `);
    }
  });

  it("converges concurrent invites for one login instead of 500ing", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-converge`;
    const orgId = `org-${suffix}`;
    await drizzle.execute(sql`
      INSERT INTO organizations (id, slug, payload)
      VALUES (${orgId}, ${`slug-${suffix}`}, '{}'::jsonb)
    `);

    try {
      // Two writers, different ids, same login: the second hits 23505 on the
      // real unique key and must converge onto the winning row.
      await upsertMembership(drizzle, invite(orgId, suffix, "a", "member"));
      await upsertMembership(drizzle, invite(orgId, suffix, "b", "admin"));
      const rows = await drizzle.execute(sql`
        SELECT id, role FROM memberships WHERE org_id = ${orgId}
      `);
      expect(rows.length).toBe(1);
      expect((rows[0] as { role: string }).role).toBe("admin");
    } finally {
      await drizzle.execute(sql`DELETE FROM organizations WHERE id = ${orgId}`);
    }
  });

  it("never clears a claimed userId on a racing invite", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-claim`;
    const orgId = `org-${suffix}`;
    await drizzle.execute(sql`
      INSERT INTO organizations (id, slug, payload)
      VALUES (${orgId}, ${`slug-${suffix}`}, '{}'::jsonb)
    `);

    try {
      const claimed: OrgMembership = {
        ...invite(orgId, suffix, "a", "member"),
        userId: `user-${suffix}`,
      };
      await upsertMembership(drizzle, claimed);
      // A concurrent invite for the same login (no userId yet) converges
      // without unclaiming the member.
      await upsertMembership(drizzle, invite(orgId, suffix, "b", "viewer"));
      const rows = await drizzle.execute(sql`
        SELECT user_id, role FROM memberships WHERE org_id = ${orgId}
      `);
      expect(rows.length).toBe(1);
      const row = rows[0] as { user_id: string | null; role: string };
      expect(row.user_id).toBe(`user-${suffix}`);
      expect(row.role).toBe("viewer");
    } finally {
      await drizzle.execute(sql`DELETE FROM organizations WHERE id = ${orgId}`);
    }
  });

  it("keeps a member removed when a role change was waiting", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-removed`;
    const orgId = `org-${suffix}`;
    await drizzle.execute(sql`
      INSERT INTO organizations (id, slug, payload)
      VALUES (${orgId}, ${`slug-${suffix}`}, '{}'::jsonb)
    `);
    const member = invite(orgId, suffix, "a");
    await upsertMembership(drizzle, member);
    try {
      expect(
        await updateMembershipRole(drizzle, { ...member, role: "viewer" }),
      ).toBe(true);
      await deleteMembership(drizzle, member.id);
      expect(
        await updateMembershipRole(drizzle, { ...member, role: "admin" }),
      ).toBe(false);
      const rows = await drizzle.execute(
        sql`SELECT id FROM memberships WHERE org_id = ${orgId}`,
      );
      expect(rows).toHaveLength(0);
    } finally {
      await drizzle.execute(sql`DELETE FROM organizations WHERE id = ${orgId}`);
    }
  });

  it("does not bring back an invite revoked while it is being claimed", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-revoke`;
    const orgId = `org-${suffix}`;
    const userId = `gh-${suffix}`;
    await drizzle.execute(sql`
      INSERT INTO organizations (id, slug, payload)
      VALUES (${orgId}, ${`slug-${suffix}`}, '{}'::jsonb)
    `);
    const pending = {
      ...invite(orgId, suffix, "a"),
      githubUserId: userId,
      createdAt: new Date().toISOString(),
    };
    await upsertMembership(drizzle, pending);
    try {
      let claim: Promise<unknown> | undefined;
      await withNamedPostgresAdvisoryLock(
        drizzle,
        orgMembersLockKey(orgId),
        async (tx) => {
          claim = provisionPersonalOrg(drizzle, userId, `Claimer-${suffix}`);
          await new Promise((resolve) => setTimeout(resolve, 300));
          await deleteMembership(tx, pending.id);
        },
      );
      await claim;
      expect(await listOrgIdsForUser(drizzle, userId)).not.toContain(orgId);
    } finally {
      await drizzle.execute(sql`
        DELETE FROM organizations
        WHERE id = ${orgId}
           OR id IN (SELECT org_id FROM memberships WHERE user_id = ${userId})
      `);
    }
  });

  it("does not wait for the org-write lock once the user is provisioned", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-provisioned`;
    const userId = `user-${suffix}`;
    const githubLogin = `Provisioned-${suffix}`;

    try {
      await provisionPersonalOrg(drizzle, userId, githubLogin);
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked!: () => void;
      const lockTaken = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = withNamedPostgresAdvisoryLock(
        drizzle,
        orgWriteLockKey(userId),
        async () => {
          locked();
          await held;
        },
      );
      await lockTaken;

      const result = await Promise.race([
        provisionPersonalOrg(drizzle, userId, githubLogin),
        new Promise<"blocked">((resolve) =>
          setTimeout(() => resolve("blocked"), 2_000),
        ),
      ]);
      release();
      await holder;
      expect(result).toEqual({ created: false });
    } finally {
      const orgIds = await listOrgIdsForUser(drizzle, userId);
      for (const id of orgIds) {
        await drizzle.execute(sql`DELETE FROM organizations WHERE id = ${id}`);
      }
    }
  });

  it("provisions exactly one personal org under concurrent sign-ins", async () => {
    const drizzle = await getDrizzle();
    const suffix = `${Date.now()}-provision`;
    const userId = `user-${suffix}`;
    const githubLogin = `Provisionee-${suffix}`;

    try {
      const [first, second] = await Promise.all([
        provisionPersonalOrg(drizzle, userId, githubLogin),
        provisionPersonalOrg(drizzle, userId, githubLogin),
      ]);
      expect([first.created, second.created].filter(Boolean)).toHaveLength(1);

      const orgIds = await listOrgIdsForUser(drizzle, userId);
      expect(orgIds).toHaveLength(1);
    } finally {
      const orgIds = await listOrgIdsForUser(drizzle, userId);
      for (const id of orgIds) {
        await drizzle.execute(sql`DELETE FROM organizations WHERE id = ${id}`);
      }
    }
  });
});
