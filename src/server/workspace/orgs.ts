import "server-only";

import type {
  Organization,
  OrgMembership,
} from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { getDrizzle } from "@complyloop/db/postgres";
import { listAlertsForProjects } from "@complyloop/db/repo/alerts";
import { listAssessmentsForProjects } from "@complyloop/db/repo/assessments";
import { listEvidenceForExportForProjects } from "@complyloop/db/repo/evidence";
import { listFindingsForExportForProjects } from "@complyloop/db/repo/findings";
import { slugifyOrgName } from "@complyloop/db/repo/orgs";
import { listRemediationsForFindings } from "@complyloop/db/repo/remediations";
import { listRequirementsForProjects } from "@complyloop/db/repo/requirements";
import type { WorkspaceSlice } from "@complyloop/db/types";

import {
  buildOrgMembershipIndex,
  membershipsForOrg,
  roleInOrg,
} from "./org-queries";

export interface CreateOrganizationResult {
  org: Organization;
  membership: OrgMembership;
}

/** `insertOrganization` makes the slug unique across tenants, which this caller cannot see. */
export function createOrganization(input: {
  name: string;
  creatorUserId: string;
  githubLogin: string;
}): CreateOrganizationResult {
  const name = input.name.trim();
  if (!name) throw new PublicError("Organization name is required.");
  const login = input.githubLogin.trim();
  if (!login) throw new PublicError("GitHub login is required.");

  const org: Organization = {
    id: crypto.randomUUID(),
    name,
    slug: slugifyOrgName(name),
    createdAt: new Date().toISOString(),
  };
  const membership: OrgMembership = {
    id: crypto.randomUUID(),
    orgId: org.id,
    role: "owner",
    userId: input.creatorUserId,
    githubLogin: login,
    createdAt: new Date().toISOString(),
  };
  return { org, membership };
}

export function exportOrgData(
  db: WorkspaceSlice,
  orgId: string,
  actorUserId: string,
  options: {
    evidenceTruncatedProjectIds?: readonly string[];
    findingsTruncatedProjectIds?: readonly string[];
  } = {},
): Record<string, unknown> {
  const index = buildOrgMembershipIndex(db.memberships);
  if (roleInOrg(index, orgId, actorUserId) !== "owner") {
    throw new PublicError("Only the organization owner can export data.");
  }
  const org = db.organizations.find((candidate) => candidate.id === orgId);
  if (!org) throw new PublicError("Organization not found.");

  const projects = db.projects.filter((project) => project.orgId === orgId);
  const projectIds = new Set(projects.map((project) => project.id));
  const findings = db.findings.filter((finding) =>
    projectIds.has(finding.projectId),
  );
  const findingIds = new Set(findings.map((finding) => finding.id));
  const evidenceTruncatedProjectIds = [
    ...(options.evidenceTruncatedProjectIds ?? []),
  ];
  const findingsTruncatedProjectIds = [
    ...(options.findingsTruncatedProjectIds ?? []),
  ];

  return {
    exportedAt: new Date().toISOString(),
    organization: org,
    memberships: membershipsForOrg(index, orgId).map((membership) => ({
      id: membership.id,
      orgId: membership.orgId,
      role: membership.role,
      userId: membership.userId ?? null,
      githubLogin: membership.githubLogin,
      createdAt: membership.createdAt,
    })),
    projects,
    requirements: db.requirements.filter((requirement) =>
      projectIds.has(requirement.projectId),
    ),
    assessments: db.assessments.filter((assessment) =>
      projectIds.has(assessment.projectId),
    ),
    findings,
    remediations: db.remediations.filter((remediation) =>
      findingIds.has(remediation.findingId),
    ),
    evidence: db.evidence.filter(
      (entry) => entry.projectId != null && projectIds.has(entry.projectId),
    ),
    alerts: db.alerts.filter((alert) => projectIds.has(alert.projectId)),
    evidenceTruncated: evidenceTruncatedProjectIds.length > 0,
    evidenceTruncatedProjectIds,
    findingsTruncated: findingsTruncatedProjectIds.length > 0,
    findingsTruncatedProjectIds,
  };
}

export interface DeleteOrganizationResult {
  deleteMembershipIds: string[];
}

/** `withOrgWrite` erases the org's evidence first; FK cascade handles projects. */
export function deleteOrganization(
  db: WorkspaceSlice,
  orgId: string,
  actorUserId: string,
): DeleteOrganizationResult {
  const index = buildOrgMembershipIndex(db.memberships);
  if (roleInOrg(index, orgId, actorUserId) !== "owner") {
    throw new PublicError(
      "Only the organization owner can delete the organization.",
    );
  }
  const org = db.organizations.find((candidate) => candidate.id === orgId);
  if (!org) throw new PublicError("Organization not found.");
  return {
    deleteMembershipIds: membershipsForOrg(index, orgId).map(
      (membership) => membership.id,
    ),
  };
}

/** Evidence and findings are windowed per project: long-lived orgs would materialize hundreds of MB. */
export async function loadOrgExportData(projectIds: string[]): Promise<{
  history: Pick<
    WorkspaceSlice,
    | "evidence"
    | "assessments"
    | "findings"
    | "remediations"
    | "requirements"
    | "alerts"
  >;
  evidenceTruncatedProjectIds: string[];
  findingsTruncatedProjectIds: string[];
}> {
  const drizzle = await getDrizzle();
  const [evidenceExport, assessments, findingsExport, requirements, alerts] =
    await Promise.all([
      listEvidenceForExportForProjects(drizzle, projectIds),
      listAssessmentsForProjects(drizzle, projectIds),
      listFindingsForExportForProjects(drizzle, projectIds),
      listRequirementsForProjects(drizzle, projectIds),
      listAlertsForProjects(drizzle, projectIds),
    ]);
  // Per project: one IN list over every project could pass Postgres's parameter limit.
  const remediations = (
    await Promise.all(
      projectIds.map((projectId) =>
        listRemediationsForFindings(
          drizzle,
          findingsExport.findings
            .filter((finding) => finding.projectId === projectId)
            .map((finding) => finding.id),
        ),
      ),
    )
  ).flat();
  return {
    history: {
      evidence: evidenceExport.records,
      assessments,
      findings: findingsExport.findings,
      remediations,
      requirements,
      alerts,
    },
    evidenceTruncatedProjectIds: evidenceExport.truncatedProjectIds,
    findingsTruncatedProjectIds: findingsExport.truncatedProjectIds,
  };
}
