import { beforeEach, describe, expect, it, vi } from "vitest";

const listInstalledGithubProjects = vi.hoisted(() => vi.fn());
const listLatestAssessmentForProject = vi.hoisted(() => vi.fn());
const activeAssessmentJobForProject = vi.hoisted(() => vi.fn());
const enqueueAssessmentJob = vi.hoisted(() => vi.fn());
const latestWebhookJobRef = vi.hoisted(() => vi.fn());
const scheduleAssessmentDrain = vi.hoisted(() => vi.fn());
const getBranch = vi.hoisted(() => vi.fn());

vi.mock("@complyloop/db/postgres", () => ({
  getDrizzle: async () => ({}),
  assessmentEnqueueLockKey: (id: string) => id,
  withNamedPostgresAdvisoryLock: (
    db: unknown,
    _key: string,
    fn: (tx: unknown) => unknown,
  ) => fn(db),
}));
vi.mock("@complyloop/db/repo/projects", () => ({
  listInstalledGithubProjects,
}));
vi.mock("@complyloop/db/repo/assessments", () => ({
  listLatestAssessmentForProject,
}));
vi.mock("../assessment/assessment-jobs", () => ({
  activeAssessmentJobForProject,
  enqueueAssessmentJob,
  latestWebhookJobRef,
}));
vi.mock("../assessment/assessment-scheduler", () => ({
  scheduleAssessmentDrain,
}));
vi.mock("../observability", () => ({ reportWarning: vi.fn() }));
vi.mock("./github-app", () => ({
  isGitHubAppConfigured: () => true,
  createInstallationAccessToken: async () => "token",
}));
vi.mock("./github", async () => ({
  ...(await vi.importActual<typeof import("./github")>("./github")),
  createOctokit: () => ({ rest: { repos: { getBranch } } }),
}));

import { sweepMissedPushes } from "./catch-up";

const OLD = "a".repeat(40);
const HEAD = "b".repeat(40);
const project = {
  id: "p1",
  orgId: "org-1",
  fullName: "acme/app",
  defaultBranch: "main",
  trackedBranch: "develop",
  installationId: 42,
};

beforeEach(() => {
  vi.resetAllMocks();
  listInstalledGithubProjects.mockResolvedValue([project]);
  listLatestAssessmentForProject.mockResolvedValue([
    { sources: { gitHead: OLD } },
  ]);
  activeAssessmentJobForProject.mockResolvedValue(null);
  latestWebhookJobRef.mockResolvedValue(OLD);
  getBranch.mockResolvedValue({ data: { commit: { sha: HEAD } } });
});

describe("sweepMissedPushes", () => {
  it("queues the tracked branch head no job ever saw", async () => {
    await expect(sweepMissedPushes()).resolves.toEqual({
      checked: 1,
      queued: 1,
      failed: 0,
    });
    expect(getBranch).toHaveBeenCalledWith({
      owner: "acme",
      repo: "app",
      branch: "develop",
    });
    // `push` makes the run authoritative; anything else would apply nothing.
    expect(enqueueAssessmentJob).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: "webhook",
        payload: { ref: HEAD, eventName: "push" },
      }),
      expect.anything(),
    );
    expect(scheduleAssessmentDrain).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "the head is assessed",
      () =>
        listLatestAssessmentForProject.mockResolvedValue([
          { sources: { gitHead: HEAD } },
        ]),
    ],
    [
      "a job for the head exists, even a failed one",
      () => latestWebhookJobRef.mockResolvedValue(HEAD),
    ],
    [
      "a job is queued or running",
      () => activeAssessmentJobForProject.mockResolvedValue({ id: "j" }),
    ],
    [
      "the project was never assessed",
      () => {
        latestWebhookJobRef.mockResolvedValue(null);
        listLatestAssessmentForProject.mockResolvedValue([]);
      },
    ],
    [
      "the branch is gone",
      () =>
        getBranch.mockRejectedValue(
          Object.assign(new Error("gone"), { status: 404 }),
        ),
    ],
  ])("queues nothing when %s", async (_case, arrange) => {
    arrange();
    await expect(sweepMissedPushes()).resolves.toMatchObject({
      queued: 0,
      failed: 0,
    });
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    expect(scheduleAssessmentDrain).not.toHaveBeenCalled();
  });

  it("leaves a push that arrived while the head was read alone", async () => {
    latestWebhookJobRef
      .mockResolvedValueOnce(OLD)
      .mockResolvedValue("c".repeat(40));
    await expect(sweepMissedPushes()).resolves.toMatchObject({ queued: 0 });
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("goes on with the other projects when one fails", async () => {
    listInstalledGithubProjects.mockResolvedValue([
      project,
      { ...project, id: "p2" },
    ]);
    getBranch.mockRejectedValueOnce(new Error("GitHub is down"));
    await expect(sweepMissedPushes()).resolves.toEqual({
      checked: 2,
      queued: 1,
      failed: 1,
    });
  });
});
