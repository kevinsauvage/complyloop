import { eq, inArray, type SQL, sql } from "drizzle-orm";

import type { Project } from "@complyloop/analysis-core/contract/project-types";

import type { DrizzleDb } from "../postgres.ts";
import { projects } from "../schema.ts";
import { deleteAssessmentJobsForProject } from "./assessment-jobs.ts";
import { projectToRow } from "./mappers.ts";

export async function insertProject(
  tx: DrizzleDb,
  project: Project,
): Promise<void> {
  await tx.insert(projects).values(projectToRow(project));
}

/**
 * Written only by GitHub deliveries, which skip the project lock: a whole-payload rewrite keeps
 * the stored values so a racing settings save cannot roll them back.
 */
const DELIVERY_OWNED_PATHS = [
  "{lastDeployment}",
  "{github,defaultBranch}",
  "{github,fullName}",
  "{github,repoId}",
] as const;

/** `jsonb_set` does not create intermediate objects: a path whose parent is absent stays absent. */
const PAYLOAD_KEEPING_DELIVERY_FIELDS = DELIVERY_OWNED_PATHS.reduce<SQL>(
  (payload, path) => sql`CASE
    WHEN projects.payload #>> ${path}::text[] IS NOT NULL
      THEN jsonb_set(${payload}, ${path}::text[], projects.payload #> ${path}::text[])
    ELSE ${payload} END`,
  sql`excluded.payload`,
);

export async function updateProject(
  tx: DrizzleDb,
  project: Project,
): Promise<void> {
  await tx
    .insert(projects)
    .values(projectToRow(project))
    .onConflictDoUpdate({
      target: projects.id,
      set: {
        name: sql`excluded.name`,
        ownerUserId: sql`excluded.owner_user_id`,
        orgId: sql`excluded.org_id`,
        payload: PAYLOAD_KEEPING_DELIVERY_FIELDS,
      },
    });
}

/** Compare-and-set in one UPDATE: concurrent deliveries race here. */
export async function recordProjectDefaultBranch(
  drizzle: DrizzleDb,
  projectId: string,
  branch: string,
): Promise<string | undefined> {
  await drizzle.execute(sql`
    UPDATE projects
    SET payload = jsonb_set(payload, '{github,defaultBranch}', to_jsonb(${branch}::text), true)
    WHERE id = ${projectId}
      AND (payload->'github'->>'defaultBranch' IS DISTINCT FROM ${branch})
  `);
  return (await getProjectById(drizzle, projectId))?.github?.defaultBranch;
}

export async function recordProjectLastDeployment(
  drizzle: DrizzleDb,
  projectId: string,
  sha: string,
): Promise<void> {
  await drizzle.execute(sql`
    UPDATE projects
    SET payload = jsonb_set(payload, '{lastDeployment}', ${JSON.stringify({ sha })}::jsonb, true)
    WHERE id = ${projectId}
      AND (payload->'lastDeployment'->>'sha') IS DISTINCT FROM ${sha}
  `);
}

/** The id is the compare-and-set key, so a rename updates only the name. */
export async function recordProjectRepositoryIdentity(
  drizzle: DrizzleDb,
  projectId: string,
  identity: { repoId: number; fullName: string },
): Promise<void> {
  await drizzle.execute(sql`
    UPDATE projects
    SET payload = jsonb_set(
      jsonb_set(
        payload - 'sourceRef',
        '{github,repoId}'::text[],
        to_jsonb(${identity.repoId}::bigint)
      ),
      '{github,fullName}'::text[],
      to_jsonb(${identity.fullName}::text)
    )
    WHERE id = ${projectId}
      AND (
        payload->'github'->>'repoId' IS DISTINCT FROM ${String(identity.repoId)}
        OR lower(payload->'github'->>'fullName') IS DISTINCT FROM lower(${identity.fullName})
      )
  `);
}

export async function deleteProject(
  tx: DrizzleDb,
  projectId: string,
): Promise<void> {
  await deleteAssessmentJobsForProject(tx, projectId);
  await tx.delete(projects).where(eq(projects.id, projectId));
}

export async function listProjectsForOrgs(
  drizzle: DrizzleDb,
  orgIds: readonly string[],
): Promise<Project[]> {
  if (orgIds.length === 0) return [];
  const rows = await drizzle
    .select()
    .from(projects)
    .where(inArray(projects.orgId, [...orgIds]));
  return rows.map((row) => row.payload);
}

export async function getProjectById(
  drizzle: DrizzleDb,
  projectId: string,
): Promise<Project | undefined> {
  const rows = await drizzle
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return rows[0]?.payload;
}

/** The same repo may be connected in several orgs: never `.limit(1)`, that is a cross-tenant bug. */
export async function findProjectsByGithubFullName(
  drizzle: DrizzleDb,
  fullName: string,
): Promise<DeliveryProject[]> {
  const normalized = fullName.toLowerCase();
  return findDeliveryProjects(
    drizzle,
    sql`lower((${projects.payload}->'github'->>'fullName')) = ${normalized}`,
  );
}

/** The repo id survives renames; `fullName` is the fallback for legacy rows. */
export async function findProjectsByGithubRepoId(
  drizzle: DrizzleDb,
  repoId: number,
): Promise<DeliveryProject[]> {
  return findDeliveryProjects(
    drizzle,
    sql`(${projects.payload}->'github'->>'repoId') = ${String(repoId)}`,
  );
}

/** Every project whose pushes reach us through a GitHub App installation. */
export async function listInstalledGithubProjects(
  drizzle: DrizzleDb,
): Promise<DeliveryProject[]> {
  return findDeliveryProjects(
    drizzle,
    sql`(${projects.payload}->'github'->>'installationId') IS NOT NULL`,
  );
}

export interface DeliveryProject {
  id: string;
  orgId: string;
  fullName?: string;
  repoId?: number;
  defaultBranch?: string;
  trackedBranch?: string;
  installationId?: number;
}

const DELIVERY_PROJECT_COLUMNS = {
  id: projects.id,
  orgId: projects.orgId,
  githubFullName: sql<
    string | null
  >`${projects.payload}->'github'->>'fullName'`,
  githubRepoId: sql<string | null>`${projects.payload}->'github'->>'repoId'`,
  githubDefaultBranch: sql<
    string | null
  >`${projects.payload}->'github'->>'defaultBranch'`,
  githubTrackedBranch: sql<
    string | null
  >`${projects.payload}->'github'->>'trackedBranch'`,
  githubInstallationId: sql<
    string | null
  >`${projects.payload}->'github'->>'installationId'`,
} as const;

type DeliveryProjectRow = {
  id: string;
  orgId: string;
  githubFullName: string | null;
  githubRepoId: string | null;
  githubDefaultBranch: string | null;
  githubTrackedBranch: string | null;
  githubInstallationId: string | null;
};

function positiveInteger(value: string | null): number | undefined {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function nonEmpty(value: string | null): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function toDeliveryProjects(
  rows: readonly DeliveryProjectRow[],
): DeliveryProject[] {
  return rows.map((row) => {
    const repoId = positiveInteger(row.githubRepoId);
    const fullName = nonEmpty(row.githubFullName);
    const trackedBranch = nonEmpty(row.githubTrackedBranch);
    const installationId = positiveInteger(row.githubInstallationId);
    return {
      id: row.id,
      orgId: row.orgId,
      ...(fullName ? { fullName } : {}),
      ...(repoId !== undefined ? { repoId } : {}),
      ...(typeof row.githubDefaultBranch === "string"
        ? { defaultBranch: row.githubDefaultBranch }
        : {}),
      ...(trackedBranch ? { trackedBranch } : {}),
      ...(installationId !== undefined ? { installationId } : {}),
    };
  });
}

async function findDeliveryProjects(
  drizzle: DrizzleDb,
  condition: SQL,
): Promise<DeliveryProject[]> {
  const rows = await drizzle
    .select(DELIVERY_PROJECT_COLUMNS)
    .from(projects)
    .where(condition)
    .orderBy(projects.id);
  return toDeliveryProjects(rows as DeliveryProjectRow[]);
}
