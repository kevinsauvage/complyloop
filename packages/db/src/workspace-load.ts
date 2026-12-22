import type {
  Alert,
  Remediation,
} from "@complyloop/analysis-core/contract/entities";
import type { FindingStatus } from "@complyloop/analysis-core/contract/statuses";

import type { DrizzleDb } from "./postgres.ts";
import { listAlertsForProject } from "./repo/alerts.ts";
import { listLatestAssessmentForProject } from "./repo/assessments.ts";
import { listFindingsForProject } from "./repo/findings.ts";
import {
  listMembershipsForOrgs,
  listOrganizationsForUser,
  listOrgIdsForUser,
  provisionPersonalOrg,
} from "./repo/orgs.ts";
import { getProjectById, listProjectsForOrgs } from "./repo/projects.ts";
import { listRemediationsForProject } from "./repo/remediations.ts";
import { listRequirementsForProject } from "./repo/requirements.ts";
import type { WorkspaceSlice } from "./types.ts";

const EMPTY_RUNTIME: Pick<
  WorkspaceSlice,
  "requirements" | "assessments" | "findings" | "remediations" | "alerts"
> = {
  requirements: [],
  assessments: [],
  findings: [],
  remediations: [],
  alerts: [],
};

export interface LoadProjectRuntimeOptions {
  findingStatuses?: readonly FindingStatus[];
  findingControlIds?: readonly string[];
  /** Never cap a write slice: it would corrupt stale-write guards and assessment payloads. */
  findingsLimit?: number;
  includeRemediations?: boolean;
  includeAlerts?: boolean;
}

export async function loadProjectRuntime(
  drizzle: DrizzleDb,
  projectId: string,
  options: LoadProjectRuntimeOptions = {},
): Promise<
  Pick<
    WorkspaceSlice,
    "requirements" | "assessments" | "findings" | "remediations" | "alerts"
  >
> {
  const [
    requirementsList,
    findingsList,
    remediationsList,
    alertsList,
    assessmentsList,
  ] = await Promise.all([
    listRequirementsForProject(drizzle, projectId),
    listFindingsForProject(drizzle, projectId, {
      statuses: options.findingStatuses,
      controlIds: options.findingControlIds,
      limit: options.findingsLimit,
    }),
    options.includeRemediations === false
      ? Promise.resolve<Remediation[]>([])
      : listRemediationsForProject(drizzle, projectId, {
          findingStatuses: options.findingStatuses,
        }),
    options.includeAlerts === false
      ? Promise.resolve<Alert[]>([])
      : listAlertsForProject(drizzle, projectId),
    listLatestAssessmentForProject(drizzle, projectId),
  ]);

  return {
    requirements: requirementsList,
    assessments: assessmentsList,
    findings: findingsList,
    remediations: options.includeRemediations === false ? [] : remediationsList,
    alerts: alertsList,
  };
}

interface WorkspaceLoadInput {
  userId: string | null;
  githubLogin: string | null;
}

async function loadWorkspaceTenancy(
  drizzle: DrizzleDb,
  input: WorkspaceLoadInput,
): Promise<{
  organizations: WorkspaceSlice["organizations"];
  memberships: WorkspaceSlice["memberships"];
  projects: WorkspaceSlice["projects"];
}> {
  if (input.userId && input.githubLogin) {
    await provisionPersonalOrg(drizzle, input.userId, input.githubLogin);
  }
  const orgIds = await listOrgIdsForUser(drizzle, input.userId);
  const [organizations, memberships, projects] = await Promise.all([
    listOrganizationsForUser(drizzle, orgIds),
    listMembershipsForOrgs(drizzle, orgIds),
    listProjectsForOrgs(drizzle, orgIds),
  ]);

  return {
    organizations,
    memberships,
    projects,
  };
}

export async function loadTenancyDb(
  drizzle: DrizzleDb,
  input: WorkspaceLoadInput,
): Promise<WorkspaceSlice> {
  const { organizations, memberships, projects } = await loadWorkspaceTenancy(
    drizzle,
    input,
  );
  return {
    organizations,
    memberships,
    projects,
    ...EMPTY_RUNTIME,
    evidence: [],
  };
}

export async function loadProjectAssessmentDb(
  drizzle: DrizzleDb,
  projectId: string,
): Promise<WorkspaceSlice> {
  const project = await getProjectById(drizzle, projectId);
  if (!project) {
    return {
      organizations: [],
      memberships: [],
      projects: [],
      ...EMPTY_RUNTIME,
      evidence: [],
    };
  }

  const runtime = await loadProjectRuntime(drizzle, projectId);

  const orgIds = [project.orgId];
  const [organizations, memberships] = await Promise.all([
    listOrganizationsForUser(drizzle, orgIds),
    listMembershipsForOrgs(drizzle, orgIds),
  ]);

  return {
    organizations,
    memberships,
    projects: [project],
    ...runtime,
    evidence: [],
    alerts: runtime.alerts,
  };
}
