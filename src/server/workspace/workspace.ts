import "server-only";

import { cache } from "react";

import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";
import type {
  Alert,
  Finding,
  Remediation,
  Requirement,
} from "@complyloop/analysis-core/contract/entities";
import type {
  Control,
  Organization,
  Project,
} from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { getDrizzle } from "@complyloop/db/postgres";
import { getAlertById } from "@complyloop/db/repo/alerts";
import { getFindingById } from "@complyloop/db/repo/findings";
import { listMembershipsForOrgs } from "@complyloop/db/repo/orgs";
import { getProjectById } from "@complyloop/db/repo/projects";
import { getRemediationByFindingId } from "@complyloop/db/repo/remediations";
import { getAiReviewById } from "@complyloop/db/repo/requirement-ai-reviews";
import { getRequirementById } from "@complyloop/db/repo/requirements";
import type { WorkspaceSlice } from "@complyloop/db/types";
import { loadTenancyDb } from "@complyloop/db/workspace-load";

import type { Permission } from "@/core/rbac";

import { getSession } from "../auth-session";
import { readActiveOrgCookie } from "./active-cookies";
import { orgsForUser, resolveActiveOrgId } from "./org-queries";
import {
  type AccessContext,
  accessFromStore,
  assertProjectPermission,
} from "./project-visibility";

export interface Workspace {
  userId: string | null;
  githubLogin: string | null;
  access: AccessContext;
  projects: Project[];
  organizations: Organization[];
  activeOrgId: string | null;
}

export function prepareWorkspaceState(
  db: Pick<WorkspaceSlice, "organizations" | "memberships" | "projects">,
  userId: string | null,
  githubLogin: string | null,
  preferredOrgId: string | null,
): Workspace {
  const access = accessFromStore(db, userId, githubLogin);
  const organizations = userId ? orgsForUser(db, userId) : [];
  const activeOrgId =
    userId != null
      ? (resolveActiveOrgId(db, userId, preferredOrgId) ?? null)
      : null;

  return {
    userId,
    githubLogin,
    access,
    projects: db.projects,
    organizations,
    activeOrgId,
  };
}

export async function readViewerSession(): Promise<{
  userId: string | null;
  githubLogin: string | null;
  preferredOrgId: string | null;
}> {
  const session = await getSession();
  const userId = session?.user?.id ?? null;
  const githubLogin = session?.user?.login ?? null;
  return {
    userId,
    githubLogin,
    preferredOrgId: userId ? await readActiveOrgCookie() : null,
  };
}

async function loadViewerWorkspaceState(): Promise<Workspace> {
  const { userId, githubLogin, preferredOrgId } = await readViewerSession();

  const db = await loadTenancyDb(await getDrizzle(), {
    userId,
    githubLogin,
  });
  return prepareWorkspaceState(db, userId, githubLogin, preferredOrgId);
}

/**
 * Pages compose two cached reads: `getWorkspace` (tenancy) and `getProjectRuntime` (rows),
 * plus `loadProjectPage`. Single-row guards and `loadProjectDb` are the only other sanctioned reads.
 */
export const getWorkspace = cache(async (): Promise<Workspace> =>
  loadViewerWorkspaceState(),
);

async function checkProjectAccess(
  project: Project,
  permission: Permission,
): Promise<Project> {
  const session = await getSession();
  const userId = session?.user?.id ?? null;
  if (!userId) throw new PublicError("Sign in to continue.");
  const memberships = await listMembershipsForOrgs(await getDrizzle(), [
    project.orgId,
  ]);
  assertProjectPermission(
    project,
    {
      userId,
      githubLogin: session?.user?.login ?? null,
      organizations: [],
      memberships,
    },
    permission,
  );
  return project;
}

/** Avoids the full tenancy load on hot endpoints. Actions use this, never raw `getDrizzle()`. */
export async function requireProjectAccess(
  projectId: string,
  permission: Permission,
): Promise<Project> {
  const project = await getProjectById(await getDrizzle(), projectId);
  if (!project) throw new PublicError("Unknown project.");
  return checkProjectAccess(project, permission);
}

export async function requireAlertAccess(
  alertId: string,
  permission: Permission,
): Promise<{ alert: Alert; project: Project }> {
  const drizzle = await getDrizzle();
  const alert = await getAlertById(drizzle, alertId);
  if (!alert) throw new PublicError("Unknown alert.");
  const project = await getProjectById(drizzle, alert.projectId);
  if (!project) throw new PublicError("Unknown alert.");
  return { alert, project: await checkProjectAccess(project, permission) };
}

export async function viewerCanViewProject(
  projectId: string,
): Promise<boolean> {
  try {
    await requireProjectAccess(projectId, "project.view");
    return true;
  } catch {
    return false;
  }
}

export function controlById(controlId: string): Control {
  const control = shippedCatalog().controls.find(
    (candidate) => candidate.id === controlId,
  );
  if (!control) throw new PublicError("Unknown control.");
  return control;
}

export const requireFinding = cache(
  async (findingId: string): Promise<Finding> => {
    const finding = await getFindingById(await getDrizzle(), findingId);
    if (!finding) throw new PublicError("Unknown finding.");
    return finding;
  },
);

/** Requirement decisions resolve their project from this row, never a cookie. */
export const requireRequirement = cache(
  async (requirementId: string): Promise<Requirement> => {
    const requirement = await getRequirementById(
      await getDrizzle(),
      requirementId,
    );
    if (!requirement) throw new PublicError("Unknown requirement.");
    return requirement;
  },
);

export const requireAiReview = cache(
  async (reviewId: string): Promise<RequirementAiReview> => {
    const review = await getAiReviewById(await getDrizzle(), reviewId);
    if (!review) throw new PublicError("Unknown review.");
    return review;
  },
);

export const requireRemediationForFinding = cache(
  async (findingId: string): Promise<Remediation> => {
    const remediation = await getRemediationByFindingId(
      await getDrizzle(),
      findingId,
    );
    if (!remediation) throw new PublicError("No remediation for that finding.");
    return remediation;
  },
);
