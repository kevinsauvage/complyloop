import "@/test-fixtures/register-action-workspace-mock";
import "@/test-fixtures/register-repo-mock";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import type { WorkspaceSlice } from "@complyloop/db/types";

import {
  actionWorkspaceMocks,
  clearRecordedWrites,
  mockProjectTx,
  recordedWrites,
} from "@/test-fixtures/action-workspace-mocks";
import { testFinding } from "@/test-fixtures/finding";
import { testProject } from "@/test-fixtures/project";
import { testRemediation } from "@/test-fixtures/remediation";
import { testWorkspace } from "@/test-fixtures/workspace";

import { createPullRequestAction } from "./pr";

const { getWorkspace, withProjectTx } = actionWorkspaceMocks;
const preparePullRequest = vi.hoisted(() => vi.fn());
const getDrizzle = vi.hoisted(() => vi.fn());
const listEvidenceForFinding = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
const assertPrRateLimit = vi.hoisted(() => vi.fn());
const getSession = vi.hoisted(() => vi.fn());

vi.mock("../auth-session", () => ({
  getSession: (...args: unknown[]) => getSession(...args),
}));

vi.mock("../rate-limit", () => ({
  assertPrRateLimit: (...args: unknown[]) => assertPrRateLimit(...args),
}));

vi.mock("../github/pr", () => ({
  preparePullRequest: (...args: unknown[]) => preparePullRequest(...args),
}));

vi.mock("@complyloop/db/postgres", () => ({
  getDrizzle: () => getDrizzle(),
}));

vi.mock("@complyloop/db/repo/evidence", () => ({
  listEvidenceForFinding: (...args: unknown[]) =>
    listEvidenceForFinding(...args),
}));

// Bypass React `cache()` in the reporting loader so per-test mock values
// apply instead of the first test's memoized result.
vi.mock("../reporting/evidence-queries", () => ({
  listEvidenceForFindingScoped: (findingId: unknown) =>
    listEvidenceForFinding({}, findingId),
}));

vi.mock("./shared", async () => {
  const actual = await vi.importActual<typeof import("./shared")>("./shared");
  return {
    ...actual,
    refresh: () => refresh(),
  };
});

const project = testProject({
  orgId: "org-1",
  github: {
    fullName: "acme/shop",
    defaultBranch: "main",
    private: false,
  },
});

const finding = testFinding();
const remediation = testRemediation({ status: "approved" });

function workspaceFor(
  role: "viewer" | "member" | "admin" | "owner",
  overrides: Partial<WorkspaceSlice> = {},
) {
  return testWorkspace({
    role,
    project,
    findings: [finding],
    remediations: [remediation],
    db: {
      ...overrides,
    },
  });
}

afterEach(() => {
  clearRecordedWrites();
  vi.clearAllMocks();
});

beforeEach(() => {
  getDrizzle.mockResolvedValue({});
  getSession.mockResolvedValue({ user: { id: "user-1" } });
  listEvidenceForFinding.mockResolvedValue([
    {
      kind: "ai_patch_ready",
      summary: "Patch ready",
      detail: {
        description: "Add alt",
        provenance: "ai",
        model: "minimax/minimax-m3",
        edits: [
          {
            path: "App.tsx",
            oldText: '<img src="x" />',
            newText: '<img src="x" alt="X" />',
          },
        ],
        complyLoopPassed: true,
        remaining: [],
      },
    },
  ]);
});

describe("createPullRequestAction", () => {
  it("denies viewers", async () => {
    getWorkspace.mockResolvedValue(workspaceFor("viewer"));
    const result = await createPullRequestAction(
      "f1",
      {
        ok: false,
        message: null,
        prUrl: null,
      },
      new FormData(),
    );
    expect(result.ok ? null : result.message).toMatch(/Not allowed/);
    expect(result.prUrl).toBeNull();
  });

  it("returns an error when the project is missing", async () => {
    getWorkspace.mockResolvedValue(workspaceFor("member", { projects: [] }));
    const result = await createPullRequestAction(
      "f1",
      {
        ok: false,
        message: null,
        prUrl: null,
      },
      new FormData(),
    );
    expect(result.ok ? null : result.message).toBe("Unknown project.");
  });

  it.each([
    [
      "dismissed finding",
      { status: "dismissed" as const },
      "approved" as const,
    ],
    ["resolved finding", { status: "resolved" as const }, "approved" as const],
    ["implemented fix", {}, "implemented" as const],
  ])("refuses a pull request for a %s", async (_name, change, status) => {
    getWorkspace.mockResolvedValue(
      testWorkspace({
        role: "member",
        project,
        findings: [{ ...finding, ...change }],
        remediations: [testRemediation({ status })],
      }),
    );
    const result = await createPullRequestAction(
      "f1",
      { ok: false, message: null, prUrl: null },
      new FormData(),
    );
    expect(result.ok).toBe(false);
    expect(preparePullRequest).not.toHaveBeenCalled();
  });

  it("records evidence when a PR is prepared", async () => {
    const workspace = workspaceFor("member");
    getWorkspace.mockResolvedValue(workspace);
    mockProjectTx(workspace);
    preparePullRequest.mockResolvedValue({
      branch: "fix/img-alt",
      base: "main",
      prUrl: "https://github.com/acme/shop/pull/1",
      title: "fix: alt text",
      message: "Opened pull request.",
    });

    const result = await createPullRequestAction(
      "f1",
      {
        ok: false,
        message: null,
        prUrl: null,
      },
      new FormData(),
    );

    expect(result).toEqual({
      ok: true,
      message: "Opened pull request.",
      prUrl: "https://github.com/acme/shop/pull/1",
    });
    expect(assertPrRateLimit).toHaveBeenCalledWith("user-1");
    expect(
      recordedWrites()?.evidence?.some(
        (row) => row.kind === "pull_request_prepared",
      ),
    ).toBe(true);
    expect(refresh).toHaveBeenCalled();
  });

  it("records draft PR creation as explicit remediation approval", async () => {
    const workspace = workspaceFor("member");
    workspace.db.remediations[0] = {
      ...remediation,
      status: "suggested",
    };
    getWorkspace.mockResolvedValue(workspace);
    mockProjectTx(workspace);
    preparePullRequest.mockResolvedValue({
      branch: "fix/img-alt",
      base: "main",
      prUrl: "https://github.com/acme/shop/pull/1",
      title: "fix: alt text",
      message: "Opened draft pull request.",
    });

    await createPullRequestAction(
      "f1",
      {
        ok: false,
        message: null,
        prUrl: null,
      },
      new FormData(),
    );

    expect(recordedWrites()?.remediations?.[0]?.status).toBe("approved");
    expect(recordedWrites()?.remediations?.[0]?.approvalAction).toBe(
      "create_draft_pull_request",
    );
    expect(
      recordedWrites()?.evidence?.some(
        (row) => row.kind === "remediation_approved",
      ),
    ).toBe(true);
  });

  it("maps prepare failures into form state", async () => {
    getWorkspace.mockResolvedValue(workspaceFor("member"));
    preparePullRequest.mockRejectedValue(
      new PublicError("GitHub token unavailable."),
    );

    const result = await createPullRequestAction(
      "f1",
      {
        ok: false,
        message: null,
        prUrl: null,
      },
      new FormData(),
    );

    expect(result.ok ? null : result.message).toMatch(
      /GitHub token unavailable/,
    );
    expect(result.prUrl).toBeNull();
  });

  it("requires a persisted verified patch candidate", async () => {
    getWorkspace.mockResolvedValue(workspaceFor("member"));
    listEvidenceForFinding.mockResolvedValue([]);

    const result = await createPullRequestAction(
      "f1",
      { ok: false, message: null, prUrl: null },
      new FormData(),
    );

    expect(result.ok ? null : result.message).toMatch(/Generate and review/);
    expect(preparePullRequest).not.toHaveBeenCalled();
  });

  it("keeps prUrl when the evidence write fails, then records pull_request_prepared on retry", async () => {
    const workspace = workspaceFor("member");
    getWorkspace.mockResolvedValue(workspace);
    preparePullRequest.mockResolvedValue({
      branch: "fix/img-alt",
      base: "main",
      prUrl: "https://github.com/acme/shop/pull/1",
      title: "fix: alt text",
      message: "Opened pull request.",
    });
    withProjectTx.mockRejectedValueOnce(new Error("db write failed"));
    mockProjectTx(workspace);

    const first = await createPullRequestAction(
      "f1",
      { ok: false, message: null, prUrl: null },
      new FormData(),
    );
    expect(first.ok).toBe(false);
    expect(first.prUrl).toBe("https://github.com/acme/shop/pull/1");
    expect(first.message).toMatch(/database write failed/i);
    expect(first.message).toMatch(/Retry/);

    const second = await createPullRequestAction("f1", first, new FormData());
    expect(second).toEqual({
      ok: true,
      message: "Opened pull request.",
      prUrl: "https://github.com/acme/shop/pull/1",
    });
    expect(
      recordedWrites()?.evidence?.some(
        (row) => row.kind === "pull_request_prepared",
      ),
    ).toBe(true);
    // prepare may run twice; reconcile inside prepare avoids a second pulls.create.
    expect(preparePullRequest).toHaveBeenCalledTimes(2);
  });
});
