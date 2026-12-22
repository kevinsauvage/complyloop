import "server-only";

import type { EvidenceRecord } from "@complyloop/analysis-core/contract/entities";
import type {
  Organization,
  OrgMembership,
  Project,
} from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import {
  acquireNamedPostgresAdvisoryLock,
  type DrizzleDb,
  getDrizzle,
  orgMembersLockKey,
  orgWriteLockKey,
  projectWriteLockKey,
} from "@complyloop/db/postgres";
import {
  deleteEvidenceForOrg,
  insertEvidenceRecords,
} from "@complyloop/db/repo/evidence";
import {
  deleteMembership,
  deleteOrganizationRow,
  insertOrganization,
  listMembershipsForOrgs,
  updateMembershipRole,
  upsertMembership,
} from "@complyloop/db/repo/orgs";
import {
  deleteProject,
  getProjectById,
  insertProject,
} from "@complyloop/db/repo/projects";
import type { WorkspaceSlice } from "@complyloop/db/types";
import { loadTenancyDb } from "@complyloop/db/workspace-load";

import type { Permission } from "@/core/rbac";

import { getSession } from "../auth-session";
import { orgsForUser } from "./org-queries";
import { stampEvidenceActor } from "./project-rows";
import { assertProjectPermission } from "./project-visibility";

export interface ProjectTx {
  tx: DrizzleDb;
  project: Project;
  userId: string | null;
  githubLogin: string | null;
  actor: string | undefined;
}

/** Before the lock (a non-member must not serialize another tenant's project) and after it (membership can be revoked meanwhile). */
async function authorizeProjectWrite(
  tx: DrizzleDb,
  projectId: string,
  permission: Permission,
  userId: string,
  githubLogin: string | null,
): Promise<Project> {
  const project = await getProjectById(tx, projectId);
  if (!project) throw new PublicError("Unknown project.");
  const memberships = await listMembershipsForOrgs(tx, [project.orgId]);
  assertProjectPermission(
    project,
    { userId, githubLogin, organizations: [], memberships },
    permission,
  );
  return project;
}

/** Every writer of a project's rows holds this lock, so a stale copy cannot revert a concurrent human decision. */
export async function withProjectTx<T>(
  projectId: string,
  permission: Permission,
  fn: (ctx: ProjectTx) => Promise<T>,
): Promise<T> {
  const session = await getSession();
  const userId = session?.user?.id ?? null;
  const githubLogin = session?.user?.login ?? null;
  if (!userId) throw new PublicError("Sign in to continue.");

  const drizzle = await getDrizzle();
  return drizzle.transaction(async (tx) => {
    await authorizeProjectWrite(tx, projectId, permission, userId, githubLogin);
    await acquireNamedPostgresAdvisoryLock(tx, projectWriteLockKey(projectId));
    const project = await authorizeProjectWrite(
      tx,
      projectId,
      permission,
      userId,
      githubLogin,
    );
    return fn({
      tx,
      project,
      userId,
      githubLogin,
      actor: githubLogin ?? userId ?? undefined,
    });
  });
}

export interface OrgWritePayload {
  insertOrgs?: Organization[];
  upsertMemberships?: OrgMembership[];
  updateMembershipRoles?: OrgMembership[];
  deleteMembershipIds?: string[];
  deleteOrgIds?: string[];
}

export interface OrgWriteContext {
  db: WorkspaceSlice;
  userId: string;
  githubLogin: string | null;
  organizations: Organization[];
}

interface LockedTenancyContext {
  tx: DrizzleDb;
  db: WorkspaceSlice;
  userId: string;
  githubLogin: string | null;
}

/** The user lock alone lets two admins of one org write its members at the same time. */
async function withLockedTenancy<T>(
  orgId: string | null,
  fn: (ctx: LockedTenancyContext) => Promise<T>,
): Promise<T> {
  const session = await getSession();
  const userId = session?.user?.id ?? null;
  const githubLogin = session?.user?.login ?? null;
  if (!userId) throw new PublicError("Sign in to continue.");

  const drizzle = await getDrizzle();
  return drizzle.transaction(async (tx) => {
    await acquireNamedPostgresAdvisoryLock(tx, orgWriteLockKey(userId));
    if (orgId) {
      await acquireNamedPostgresAdvisoryLock(tx, orgMembersLockKey(orgId));
    }
    const db = await loadTenancyDb(tx, {
      userId,
      githubLogin,
    });
    return fn({ tx, db, userId, githubLogin });
  });
}

/** `orgId` is the existing organization being changed; null when creating one. */
export async function withOrgWrite<T>(
  orgId: string | null,
  fn: (
    ctx: OrgWriteContext,
  ) =>
    | Promise<OrgWritePayload & { result: T }>
    | (OrgWritePayload & { result: T }),
): Promise<T> {
  return withLockedTenancy(orgId, async ({ tx, db, userId, githubLogin }) => {
    const organizations = orgsForUser(db, userId);
    const {
      result,
      insertOrgs,
      upsertMemberships,
      updateMembershipRoles,
      deleteMembershipIds,
      deleteOrgIds,
    } = await fn({ db, userId, githubLogin, organizations });

    for (const org of insertOrgs ?? []) {
      await insertOrganization(tx, org);
    }
    for (const membership of upsertMemberships ?? []) {
      await upsertMembership(tx, membership);
    }
    for (const membership of updateMembershipRoles ?? []) {
      if (!(await updateMembershipRole(tx, membership))) {
        throw new PublicError("Member no longer exists.");
      }
    }
    for (const id of deleteMembershipIds ?? []) {
      await deleteMembership(tx, id);
    }
    for (const id of deleteOrgIds ?? []) {
      // Org deletion erases evidence (owner-gated); project disconnect keeps retention.
      await deleteEvidenceForOrg(tx, id);
      await deleteOrganizationRow(tx, id);
    }

    return result;
  });
}

export interface ConnectWritePayload {
  insertProjects?: Project[];
  deleteProjectIds?: string[];
  evidence?: EvidenceRecord[];
}

export interface ConnectWriteContext {
  db: WorkspaceSlice;
  userId: string;
  githubLogin: string | null;
}

/** User-scoped org lock, not the project lock: a connect has no project row yet. */
export async function withConnectWrite<T>(
  fn: (
    ctx: ConnectWriteContext,
  ) =>
    | Promise<ConnectWritePayload & { result: T }>
    | (ConnectWritePayload & { result: T }),
): Promise<T> {
  return withLockedTenancy(null, async ({ tx, db, userId, githubLogin }) => {
    const { result, insertProjects, deleteProjectIds, evidence } = await fn({
      db,
      userId,
      githubLogin,
    });

    for (const id of deleteProjectIds ?? []) {
      await deleteProject(tx, id);
    }
    for (const project of insertProjects ?? []) {
      await insertProject(tx, project);
    }
    stampEvidenceActor(evidence, githubLogin ?? userId);
    await insertEvidenceRecords(tx, evidence ?? []);

    return result;
  });
}
