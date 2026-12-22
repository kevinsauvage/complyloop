"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { ORG_ROLES } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import type { ActionState } from "@/core/actions/action-state";
import { parseForm, requiredField } from "@/core/actions/validate";

import { runAction } from "../action-state";
import { getGitHubAccessToken } from "../github/access-token";
import { lookupGitHubUser } from "../github/github";
import {
  assertOrgCreateRateLimit,
  assertOrgInviteRateLimit,
} from "../rate-limit";
import { writeActiveOrgCookie } from "../workspace/active-cookies";
import {
  changeOrgMemberRole,
  inviteOrgMember,
  leaveOrgMember,
  removeOrgMember,
} from "../workspace/org-membership";
import { resolveActiveOrgId } from "../workspace/org-queries";
import { createOrganization, deleteOrganization } from "../workspace/orgs";
import { getWorkspace } from "../workspace/workspace";
import { withOrgWrite } from "../workspace/workspace-write";
import { refresh, requireSignedIn } from "./shared";

const ASSIGNABLE_ORG_ROLES = ORG_ROLES.filter(
  (role): role is "admin" | "member" | "viewer" => role !== "owner",
);

const switchOrgInput = z.object({
  orgId: requiredField("An organization id is required."),
});

const createOrgInput = z.object({
  name: requiredField("Enter an organization name.", 200),
});

const inviteOrgMemberInput = z.object({
  orgId: requiredField("Select an organization."),
  githubLogin: requiredField("Enter a GitHub username.", 39),
  role: z.enum(ASSIGNABLE_ORG_ROLES, {
    error: "Choose a role: admin, member, or viewer.",
  }),
});

const orgMembershipInput = z.object({
  orgId: requiredField("Organization id is required."),
  membershipId: requiredField("Membership id is required."),
});

const changeOrgMemberRoleInput = orgMembershipInput.extend({
  role: z.enum(ASSIGNABLE_ORG_ROLES, {
    error: "Choose a role: admin, member, or viewer.",
  }),
});

const deleteOrgInput = orgMembershipInput.pick({ orgId: true }).extend({
  confirm: z.literal("DELETE", {
    error: "Type DELETE to confirm organization deletion.",
  }),
});

export async function switchOrgAction(formData: FormData): Promise<void> {
  const { orgId } = parseForm(switchOrgInput, formData);
  await requireSignedIn("Sign in to switch organizations.");

  const { organizations } = await getWorkspace();
  if (!organizations.some((org) => org.id === orgId)) {
    throw new PublicError("You are not a member of that organization.");
  }
  await writeActiveOrgCookie(orgId);
  refresh();
  // The current URL's project may not be in the org just switched to.
  redirect("/projects");
}

export async function createOrgAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { userId, githubLogin } = await requireSignedIn(
      "Sign in with GitHub to create an organization.",
    );
    if (!githubLogin) {
      throw new PublicError("Sign in with GitHub to create an organization.");
    }
    await assertOrgCreateRateLimit(userId);
    const { name } = parseForm(createOrgInput, formData);

    const org = await withOrgWrite(null, () => {
      const { org: created, membership } = createOrganization({
        name,
        creatorUserId: userId,
        githubLogin,
      });
      return {
        result: created,
        insertOrgs: [created],
        upsertMemberships: [membership],
      };
    });
    await writeActiveOrgCookie(org.id);
    refresh();
    return `Created organization "${org.name}".`;
  });
}

export async function inviteOrgMemberAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { userId } = await requireSignedIn(
      "Sign in to manage organization members.",
    );
    const { orgId, githubLogin, role } = parseForm(
      inviteOrgMemberInput,
      formData,
    );
    await assertOrgInviteRateLimit(userId);

    // The invite binds to the GitHub id, so the login must resolve now or it can never be claimed.
    const login = githubLogin.trim().replace(/^@/, "");
    const inviterToken = await getGitHubAccessToken();
    if (!inviterToken) {
      throw new PublicError(
        "Could not read your GitHub token. Sign out and sign in again to invite members.",
      );
    }
    const lookup = await lookupGitHubUser(inviterToken, login);
    if (lookup.status === "not-found") {
      throw new PublicError(`No GitHub user "@${login}" — check the spelling.`);
    }
    if (lookup.status === "unverifiable") {
      throw new PublicError(
        `Could not verify "@${login}" with GitHub right now. Try again in a moment.`,
      );
    }

    const { membership, isNew } = await withOrgWrite(orgId, ({ db }) => {
      const invited = inviteOrgMember(
        db,
        orgId,
        userId,
        lookup.login,
        role,
        lookup.id,
      );
      return {
        result: {
          membership: invited,
          isNew: !db.memberships.some(
            (candidate) => candidate.id === invited.id,
          ),
        },
        upsertMemberships: [invited],
      };
    });
    refresh();
    return isNew
      ? `Invited @${membership.githubLogin} as ${role}.`
      : `Updated @${membership.githubLogin} role to ${role}.`;
  });
}

export async function removeOrgMemberAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { userId } = await requireSignedIn(
      "Sign in to manage organization members.",
    );

    const { orgId, membershipId } = parseForm(orgMembershipInput, formData);

    let revokedInvite = false;
    await withOrgWrite(orgId, ({ db }) => {
      const target = db.memberships.find(
        (membership) =>
          membership.id === membershipId && membership.orgId === orgId,
      );
      revokedInvite = Boolean(target && !target.userId);
      removeOrgMember(db, orgId, userId, membershipId);
      return { result: undefined, deleteMembershipIds: [membershipId] };
    });
    refresh();
    return revokedInvite ? "Invite revoked." : "Member removed.";
  });
}

/** The target is always the caller, so there is no membership id to forge. */
export async function leaveOrgMemberAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { userId } = await requireSignedIn(
      "Sign in to leave an organization.",
    );
    const { orgId } = parseForm(
      orgMembershipInput.pick({ orgId: true }),
      formData,
    );

    await withOrgWrite(orgId, ({ db }) => {
      const left = leaveOrgMember(db, orgId, userId);
      return {
        result: undefined,
        deleteMembershipIds: [left.removedMembershipId],
      };
    });
    refresh();
    return "You left the organization.";
  });
}

export async function changeOrgMemberRoleAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { userId } = await requireSignedIn(
      "Sign in to manage organization members.",
    );

    const { orgId, membershipId, role } = parseForm(
      changeOrgMemberRoleInput,
      formData,
    );

    await withOrgWrite(orgId, ({ db }) => {
      const membership = changeOrgMemberRole(
        db,
        orgId,
        userId,
        membershipId,
        role,
      );
      return { result: undefined, updateMembershipRoles: [membership] };
    });
    refresh();
    return `Role updated to ${role}.`;
  });
}

export async function deleteOrgAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { userId } = await requireSignedIn(
      "Sign in to delete an organization.",
    );

    const { orgId } = parseForm(deleteOrgInput, formData);

    let nextOrgId: string | undefined;
    await withOrgWrite(orgId, ({ db }) => {
      const { deleteMembershipIds } = deleteOrganization(db, orgId, userId);
      nextOrgId = resolveActiveOrgId(
        {
          organizations: db.organizations.filter((org) => org.id !== orgId),
          memberships: db.memberships.filter(
            (membership) => membership.orgId !== orgId,
          ),
        },
        userId,
        null,
      );
      return {
        result: undefined,
        deleteOrgIds: [orgId],
        deleteMembershipIds,
      };
    });
    if (nextOrgId) {
      await writeActiveOrgCookie(nextOrgId);
    }
    refresh();
    return "Organization deleted, including its evidence history.";
  });
}
