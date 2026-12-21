import "server-only";

import fs from "node:fs";

import { defaultConnectPreset } from "@complyloop/analysis-core/catalog/registry";
import { type EvidenceRecord } from "@complyloop/analysis-core/contract/entities";
import type {
  Project,
  ProjectGitHubMeta,
} from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { hasSourceFiles } from "@complyloop/analysis-core/source-files";
import { newEvidenceRecord } from "@complyloop/db/repo/mappers";
import { nextUniqueSlug } from "@complyloop/db/repo/orgs";
import type { WorkspaceSlice } from "@complyloop/db/types";

import { projectRepoUrl } from "@/core/project-url";
import { canOnProject } from "@/core/rbac";

import { withRepoCheckout } from "../assessment/repo-checkout";
import { normalizeGitHubFullName } from "../github/github";

export function deriveProjectName(fullName: string): string {
  const base = fullName.trim().split("/").filter(Boolean).at(-1) ?? "project";
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "project";
}

export function assertAssessableRoot(rootPath: string): void {
  if (!fs.existsSync(rootPath)) {
    throw new PublicError(`Path does not exist: ${rootPath}`, "connect");
  }
  const stats = fs.statSync(rootPath);
  if (!stats.isDirectory()) {
    throw new PublicError(`Path is not a directory: ${rootPath}`, "connect");
  }
  if (!hasSourceFiles(rootPath, "script")) {
    throw new PublicError(
      `No .tsx/.jsx/.ts/.js source files found under ${rootPath}. Connect a React/TypeScript project.`,
      "connect",
    );
  }
}

export function uniqueProjectName(db: WorkspaceSlice, desired: string): string {
  return nextUniqueSlug(
    desired,
    new Set(db.projects.map((project) => project.name)),
  );
}

/** The repo id counts too: a renamed repo must not be connected twice (both would get every delivery). */
export function isConnectedGitHubProject(
  project: Project,
  normalizedFullName: string,
  activeOrgId: string | null,
  repoId?: number,
): boolean {
  if (!activeOrgId) return false;
  if (project.source !== "github" || project.orgId !== activeOrgId)
    return false;
  if (repoId !== undefined && project.github?.repoId === repoId) return true;
  if (!project.github?.fullName) return false;
  return (
    normalizeGitHubFullName(project.github.fullName) === normalizedFullName
  );
}

export function findConnectedGitHubProject(
  projects: ReadonlyArray<Project>,
  fullName: string,
  activeOrgId: string | null,
  repoId?: number,
): Project | undefined {
  if (!activeOrgId) return undefined;
  const needle = normalizeGitHubFullName(fullName);
  return projects.find((project) =>
    isConnectedGitHubProject(project, needle, activeOrgId, repoId),
  );
}

export function connectedGitHubProjectsByFullName(
  projects: ReadonlyArray<Project>,
  activeOrgId: string | null,
): Record<string, string> {
  if (!activeOrgId) return {};
  const map: Record<string, string> = {};
  for (const project of projects) {
    if (project.source !== "github" || !project.github?.fullName) continue;
    if (project.orgId !== activeOrgId) continue;
    map[normalizeGitHubFullName(project.github.fullName)] = project.id;
  }
  return map;
}

interface ConnectGitHubRepoInput {
  fullName: string;
  repoId: number;
  defaultBranch: string;
  private: boolean;
  ownerUserId: string;
  orgId: string;
  installationId?: number;
}

/** Clones: call before the org write lock, or the clone pins a connection and a lock. */
export async function assertGitHubRepoAssessable(input: {
  fullName: string;
  accessToken: string;
}): Promise<void> {
  await withRepoCheckout(
    { fullName: input.fullName, accessToken: input.accessToken },
    async (rootPath) => {
      assertAssessableRoot(rootPath);
    },
  );
}

export async function connectGitHubRepo(
  db: WorkspaceSlice,
  input: ConnectGitHubRepoInput,
): Promise<{ project: Project; evidence: EvidenceRecord[] }> {
  const fullName = input.fullName.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName)) {
    throw new PublicError(
      `Invalid GitHub repository name: ${fullName}`,
      "connect",
    );
  }
  if (!input.orgId) {
    throw new PublicError(
      "Select an organization before connecting a repository.",
      "connect",
    );
  }

  const existing = findConnectedGitHubProject(
    db.projects,
    fullName,
    input.orgId,
    input.repoId,
  );
  if (existing) {
    return { project: existing, evidence: [] };
  }

  const name = uniqueProjectName(db, deriveProjectName(fullName));
  const github: ProjectGitHubMeta = {
    fullName,
    repoId: input.repoId,
    defaultBranch: input.defaultBranch || "main",
    private: input.private,
    ...(input.installationId != null
      ? { installationId: input.installationId }
      : {}),
  };

  const orgId = input.orgId;

  const connectPreset = defaultConnectPreset();

  const project: Project = {
    id: crypto.randomUUID(),
    name,
    source: "github",
    ownerUserId: input.ownerUserId,
    orgId,
    github,
    defaultPresetId: connectPreset.id,
    createdAt: new Date().toISOString(),
  };
  return {
    project,
    evidence: [
      newEvidenceRecord({
        kind: "project_connected",
        summary: `Connected GitHub repository ${fullName}`,
        projectId: project.id,
        detail: {
          source: project.source,
          sourceRef: projectRepoUrl(project),
          fullName: project.github?.fullName,
          orgId,
        },
      }),
    ],
  };
}

// Only the FK-less `project_disconnected` evidence survives; its `orgId` is what `deleteEvidenceForOrg` erases by.
export function disconnectGitHubRepo(
  db: WorkspaceSlice,
  projectId: string,
  userId: string,
): {
  deleteProjectId: string;
  evidence: EvidenceRecord;
} {
  const project = db.projects.find((candidate) => candidate.id === projectId);
  if (!project) {
    throw new PublicError("Unknown project.", "connect");
  }
  if (project.source !== "github") {
    throw new PublicError(
      "Only GitHub projects can be disconnected.",
      "connect",
    );
  }
  if (!canOnProject(project, db.memberships, userId, "project.connect")) {
    throw new PublicError(
      "You do not have permission to disconnect this project.",
      "connect",
    );
  }

  const fullName = project.github?.fullName ?? project.name;
  const evidence = newEvidenceRecord({
    kind: "project_disconnected",
    summary: `Disconnected GitHub repository ${fullName}`,
    projectId: project.id,
    detail: {
      source: "github",
      fullName,
      orgId: project.orgId,
    },
  });

  return { deleteProjectId: projectId, evidence };
}
