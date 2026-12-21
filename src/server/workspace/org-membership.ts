import "server-only";

import type {
  OrgMembership,
  OrgRole,
} from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import type { WorkspaceSlice } from "@complyloop/db/types";

import { isOrgRole } from "@/core/rbac";

import {
  buildOrgMembershipIndex,
  membershipsForOrg,
  roleInOrg,
} from "./org-queries";

function assertCanAssignRole(actorRole: OrgRole, role: OrgRole): void {
  if (role === "owner") {
    throw new PublicError(
      "Cannot invite another owner; transfer is not supported.",
    );
  }
  if (role === "admin" && actorRole !== "owner") {
    throw new PublicError("Only org owners can invite or assign admins.");
  }
}

function assertCanManageTarget(
  actorRole: OrgRole,
  targetRole: OrgRole,
  action: "remove" | "change",
): void {
  if (targetRole === "owner") {
    throw new PublicError(
      action === "remove"
        ? "Cannot remove the organization owner."
        : "Cannot change the organization owner's role.",
    );
  }
  if (targetRole === "admin" && actorRole !== "owner") {
    throw new PublicError("Only org owners can change or remove admins.");
  }
}

export function findOrgMembershipByLogin(
  db: WorkspaceSlice,
  orgId: string,
  githubLogin: string,
): OrgMembership | undefined {
  const login = githubLogin.trim().replace(/^@/, "").toLowerCase();
  if (!login) return undefined;
  return membershipsForOrg(buildOrgMembershipIndex(db.memberships), orgId).find(
    (membership) => membership.githubLogin.toLowerCase() === login,
  );
}

/** Bound to the GitHub id. A login held by another account is refused, never re-targeted. */
export function inviteOrgMember(
  db: WorkspaceSlice,
  orgId: string,
  actorUserId: string,
  githubLogin: string,
  role: OrgRole,
  githubUserId: string,
): OrgMembership {
  const index = buildOrgMembershipIndex(db.memberships);
  const actorRole = roleInOrg(index, orgId, actorUserId);
  if (actorRole !== "owner" && actorRole !== "admin") {
    throw new PublicError("Only org owners and admins can invite members.");
  }
  assertCanAssignRole(actorRole, role);
  const login = githubLogin.trim().replace(/^@/, "");
  if (!login) throw new PublicError("GitHub login is required.");
  if (!isOrgRole(role)) {
    throw new PublicError("Invalid role.");
  }

  const existing = membershipsForOrg(index, orgId).find(
    (membership) =>
      membership.userId === githubUserId ||
      membership.githubUserId === githubUserId,
  );
  if (existing) {
    assertCanManageTarget(actorRole, existing.role, "change");
    return { ...existing, role };
  }

  const sameLogin = findOrgMembershipByLogin(db, orgId, login);
  if (sameLogin) {
    // A pending row with no binding predates id-bound invites: adopt the id.
    if (sameLogin.userId == null && sameLogin.githubUserId == null) {
      assertCanManageTarget(actorRole, sameLogin.role, "change");
      return { ...sameLogin, role, githubUserId };
    }
    throw new PublicError(
      `@${login} is already a member of this organization as another GitHub account. Remove that member before inviting this account.`,
    );
  }

  return {
    id: crypto.randomUUID(),
    orgId,
    role,
    githubLogin: login.toLowerCase(),
    githubUserId,
    createdAt: new Date().toISOString(),
  };
}

export function removeOrgMember(
  db: WorkspaceSlice,
  orgId: string,
  actorUserId: string,
  membershipId: string,
): void {
  const index = buildOrgMembershipIndex(db.memberships);
  const actorRole = roleInOrg(index, orgId, actorUserId);
  if (actorRole !== "owner" && actorRole !== "admin") {
    throw new PublicError("Only org owners and admins can remove members.");
  }
  const target = membershipsForOrg(index, orgId).find(
    (membership) => membership.id === membershipId,
  );
  if (!target) throw new PublicError("Membership not found.");
  assertCanManageTarget(actorRole, target.role, "remove");
}

/** The last owner cannot leave while others remain; the last member deletes the org instead. */
export function leaveOrgMember(
  db: WorkspaceSlice,
  orgId: string,
  actorUserId: string,
): { removedMembershipId: string } {
  const members = membershipsForOrg(
    buildOrgMembershipIndex(db.memberships),
    orgId,
  );
  const target = members.find(
    (membership) => membership.userId === actorUserId,
  );
  if (!target)
    throw new PublicError("You are not a member of that organization.");
  if (members.length <= 1) {
    throw new PublicError(
      "You are the last member — delete the organization instead of leaving it.",
    );
  }
  if (target.role === "owner") {
    const otherOwner = members.some(
      (membership) =>
        membership.role === "owner" && membership.userId !== actorUserId,
    );
    if (!otherOwner) {
      throw new PublicError(
        "You are the last owner — assign another owner before leaving.",
      );
    }
  }
  return { removedMembershipId: target.id };
}

export function changeOrgMemberRole(
  db: WorkspaceSlice,
  orgId: string,
  actorUserId: string,
  membershipId: string,
  role: OrgRole,
): OrgMembership {
  if (!isOrgRole(role)) {
    throw new PublicError("Invalid role.");
  }
  const index = buildOrgMembershipIndex(db.memberships);
  const actorRole = roleInOrg(index, orgId, actorUserId);
  if (actorRole !== "owner" && actorRole !== "admin") {
    throw new PublicError(
      "Only org owners and admins can change member roles.",
    );
  }
  assertCanAssignRole(actorRole, role);
  const target = membershipsForOrg(index, orgId).find(
    (membership) => membership.id === membershipId,
  );
  if (!target) throw new PublicError("Membership not found.");
  assertCanManageTarget(actorRole, target.role, "change");
  return { ...target, role };
}
