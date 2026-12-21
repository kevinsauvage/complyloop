import { vi } from "vitest";

import type {
  EvidenceRecord,
  Finding,
  Remediation,
  Requirement,
} from "@complyloop/analysis-core/contract/entities";
import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { assertProjectPermission } from "@/server/workspace/project-visibility";

import type { TestWorkspace } from "./workspace";

const withProjectTx = vi.fn();
const withOrgWrite = vi.fn();
const withProjectLock = vi.fn();
const withConnectWrite = vi.fn();
const getWorkspace = vi.fn();

export interface RecordedWrites {
  findings: Finding[];
  remediations: Remediation[];
  requirements: Requirement[];
  evidence: EvidenceRecord[];
  project?: Project;
}

const writes: RecordedWrites = {
  findings: [],
  remediations: [],
  requirements: [],
  evidence: [],
};

export function recordedWrites(): RecordedWrites {
  return writes;
}

export function clearRecordedWrites(): void {
  writes.findings.length = 0;
  writes.remediations.length = 0;
  writes.requirements.length = 0;
  writes.evidence.length = 0;
  delete writes.project;
}

export function replaceById<T extends { id: string }>(
  list: T[],
  item: T,
): void {
  const index = list.findIndex((candidate) => candidate.id === item.id);
  if (index >= 0) list[index] = item;
  else list.push(item);
}

const tx = {} as never;

let store: TestWorkspace | null = null;

export function mockStore(): TestWorkspace | null {
  return store;
}

export function mockProjectTx(workspace: TestWorkspace): void {
  store = workspace;
  withProjectTx.mockImplementation(
    async (
      projectId: string,
      permission: Parameters<typeof assertProjectPermission>[2],
      fn: (ctx: unknown) => Promise<unknown>,
    ) => {
      const project = workspace.projects.find(
        (candidate) => candidate.id === projectId,
      );
      if (!project) throw new PublicError("Unknown project.");
      assertProjectPermission(project, workspace.access, permission);
      return fn({
        tx,
        project,
        userId: workspace.userId,
        githubLogin: workspace.githubLogin,
        actor: workspace.githubLogin ?? workspace.userId ?? undefined,
      });
    },
  );
}

export const actionWorkspaceMocks = {
  withProjectTx,
  withOrgWrite,
  withProjectLock,
  withConnectWrite,
  getWorkspace,
  replaceById,
  writes,
};

export const actionAuthMocks = {
  auth: vi.fn(),
  getGitHubAccessToken: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
};
