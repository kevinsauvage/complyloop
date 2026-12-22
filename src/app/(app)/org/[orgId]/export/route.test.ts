import { beforeEach, describe, expect, it, vi } from "vitest";

import { RateLimitError } from "@/server/rate-limit";
import { testProject } from "@/test-fixtures/project";

const getWorkspace = vi.hoisted(() => vi.fn());
const loadOrgExportData = vi.hoisted(() => vi.fn());
const loadOrgAiExport = vi.hoisted(() => vi.fn());
const assertExportRateLimit = vi.hoisted(() => vi.fn());

vi.mock("@/server/workspace/workspace", () => ({ getWorkspace }));
vi.mock("@/server/ai/ai-config", () => ({ loadOrgAiExport }));
vi.mock("@/server/workspace/orgs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/workspace/orgs")>()),
  loadOrgExportData,
}));
vi.mock("@/server/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/rate-limit")>()),
  assertExportRateLimit,
}));

import { GET } from "./route";

const org = {
  id: "org-1",
  name: "Acme",
  slug: "acme",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function workspace(
  role: string,
  projectCount = 1,
  userId: string | null = "u1",
) {
  return {
    userId,
    organizations: [org],
    projects: Array.from({ length: projectCount }, (_, n) =>
      testProject({ id: `p-${n}`, orgId: "org-1" }),
    ),
    access: {
      memberships: [
        { id: "m1", orgId: "org-1", userId: "u1", githubLogin: "alice", role },
      ],
    },
  };
}

const get = () =>
  GET(new Request("http://localhost/"), {
    params: Promise.resolve({ orgId: "org-1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  getWorkspace.mockResolvedValue(workspace("owner"));
  loadOrgAiExport.mockResolvedValue({ configuration: null, recentChanges: [] });
  loadOrgExportData.mockResolvedValue({
    history: {
      evidence: [],
      assessments: [],
      findings: [],
      remediations: [],
      requirements: [],
      alerts: [],
    },
    evidenceTruncatedProjectIds: [],
    findingsTruncatedProjectIds: [],
  });
});

describe("GET /org/[orgId]/export", () => {
  it("downloads the organization for its owner", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toMatch(
      /complyloop-acme-\d{4}-\d\d-\d\d\.json/,
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.organization).toMatchObject({ slug: "acme" });
    expect(body.ai).toEqual({ configuration: null, recentChanges: [] });
    expect(assertExportRateLimit).toHaveBeenCalledWith("u1");
    expect(loadOrgExportData).toHaveBeenCalledWith(["p-0"]);
  });

  it.each([
    ["an admin", workspace("admin"), /Only the organization owner/],
    ["a signed-out visitor", workspace("owner", 1, null), /Sign in/],
    ["too many projects", workspace("owner", 51), /limited to 50 projects/],
  ])("refuses %s before loading anything", async (_name, view, message) => {
    getWorkspace.mockResolvedValue(view);
    const response = await get();
    expect(response.status).toBe(403);
    expect(await response.text()).toMatch(message);
    expect(loadOrgExportData).not.toHaveBeenCalled();
  });

  it("answers 429 at the rate limit", async () => {
    assertExportRateLimit.mockRejectedValueOnce(new RateLimitError());
    expect((await get()).status).toBe(429);
  });

  it("does not turn a database failure into a refusal", async () => {
    loadOrgExportData.mockRejectedValue(new Error("db down"));
    await expect(get()).rejects.toThrow("db down");
  });
});
