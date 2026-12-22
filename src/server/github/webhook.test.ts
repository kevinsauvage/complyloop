import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleGitHubWebhookEvent, verifyGitHubSignature } from "./webhook";

const findProjectsByGithubFullName = vi.hoisted(() => vi.fn());
const findProjectsByGithubRepoId = vi.hoisted(() => vi.fn());
const recordProjectDefaultBranch = vi.hoisted(() => vi.fn());
const recordProjectLastDeployment = vi.hoisted(() => vi.fn());
const recordProjectRepositoryIdentity = vi.hoisted(() => vi.fn());
const enqueueAssessmentJob = vi.hoisted(() => vi.fn());
const assertRateLimit = vi.hoisted(() => vi.fn());
const latestWebhookJobRef = vi.hoisted(() => vi.fn());
const appConfigured = vi.hoisted(() => vi.fn(() => false));
const repositoryRequest = vi.hoisted(() => vi.fn());

const locked = vi.hoisted(() => ({ isLockedTx: true }));
vi.mock("@complyloop/db/postgres", () => ({
  getDrizzle: async () => ({}),
  assessmentEnqueueLockKey: (id: string) => id,
  withNamedPostgresAdvisoryLock: (
    _db: unknown,
    _key: string,
    fn: (tx: unknown) => unknown,
  ) => fn(locked),
}));
vi.mock("@complyloop/db/repo/projects", () => ({
  findProjectsByGithubFullName: (...args: unknown[]) =>
    findProjectsByGithubFullName(...args),
  findProjectsByGithubRepoId: (...args: unknown[]) =>
    findProjectsByGithubRepoId(...args),
  recordProjectDefaultBranch: (...args: unknown[]) =>
    recordProjectDefaultBranch(...args),
  recordProjectLastDeployment: (...args: unknown[]) =>
    recordProjectLastDeployment(...args),
  recordProjectRepositoryIdentity: (...args: unknown[]) =>
    recordProjectRepositoryIdentity(...args),
}));
vi.mock("../assessment/assessment-jobs", () => ({
  enqueueAssessmentJob,
  latestWebhookJobRef,
}));
vi.mock("../rate-limit", () => ({ assertRateLimit }));
vi.mock("./github-app", () => ({
  isGitHubAppConfigured: () => appConfigured(),
  createInstallationAccessToken: async () => "installation-token",
}));
const trackedBranchHead = vi.hoisted(() => vi.fn());
vi.mock("./branch-head", () => ({ trackedBranchHead }));
vi.mock("./github", () => ({
  createOctokit: () => ({ request: repositoryRequest }),
}));

beforeEach(() => {
  findProjectsByGithubFullName.mockResolvedValue([]);
  findProjectsByGithubRepoId.mockResolvedValue([]);
  recordProjectRepositoryIdentity.mockResolvedValue(undefined);
});

afterEach(() => {
  delete process.env.GITHUB_WEBHOOK_SECRET;
  appConfigured.mockReturnValue(false);
  vi.clearAllMocks();
  findProjectsByGithubRepoId.mockReset();
  recordProjectRepositoryIdentity.mockReset();
});

describe("a delivery for several projects", () => {
  it("still queues the others when one project fails", async () => {
    findProjectsByGithubRepoId.mockResolvedValue(
      ["p1", "p2", "p3"].map((id) => ({
        id,
        orgId: `org-${id}`,
        fullName: "acme/app",
        repoId: 7,
        defaultBranch: "main",
        installationId: 42,
      })),
    );
    const failure = new Error("rate limited");
    assertRateLimit.mockImplementation(async (key: string) => {
      if (key === "webhook:p2") throw failure;
    });
    enqueueAssessmentJob.mockImplementation(
      async ({ projectId }: { projectId: string }) => ({
        id: `job-${projectId}`,
      }),
    );

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { id: 7, full_name: "acme/app", default_branch: "main" },
        installation: { id: 42 },
        ref: "refs/heads/main",
        after: "a".repeat(40),
      },
      "delivery-fanout",
    );
    assertRateLimit.mockReset();

    expect(result.handled).toBe(true);
    expect(result.jobIds).toEqual(["job-p1", "job-p3"]);
    expect(result.errors).toEqual([{ projectId: "p2", error: failure }]);
  });
});

describe("verifyGitHubSignature", () => {
  it("accepts a valid HMAC SHA-256 signature", async () => {
    process.env.GITHUB_WEBHOOK_SECRET = "test-secret";
    const body = '{"action":"opened"}';
    const digest = createHmac("sha256", "test-secret")
      .update(body)
      .digest("hex");
    expect(await verifyGitHubSignature(body, `sha256=${digest}`)).toBe(true);
  });

  it("rejects missing or invalid signatures", async () => {
    process.env.GITHUB_WEBHOOK_SECRET = "test-secret";
    expect(await verifyGitHubSignature("{}", null)).toBe(false);
    expect(await verifyGitHubSignature("{}", "sha256=deadbeef")).toBe(false);
  });

  it("rejects everything when no webhook secret is configured", async () => {
    delete process.env.GITHUB_WEBHOOK_SECRET;
    const body = '{"action":"opened"}';
    const digest = createHmac("sha256", "test-secret")
      .update(body)
      .digest("hex");
    expect(await verifyGitHubSignature(body, `sha256=${digest}`)).toBe(false);
    expect(await verifyGitHubSignature(body, null)).toBe(false);
  });
});

describe("handleGitHubWebhookEvent", () => {
  it("enqueues an idempotent push assessment without cloning in the request path", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        defaultBranch: "main",
      },
    ]);
    enqueueAssessmentJob.mockResolvedValue({ id: "job-1" });

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { full_name: "acme/app" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-1",
    );

    expect(assertRateLimit).toHaveBeenCalledWith("webhook:p1", 60, 60_000);
    expect(enqueueAssessmentJob).toHaveBeenCalledWith({
      projectId: "p1",
      trigger: "webhook",
      idempotencyKey: "delivery-1:p1",
      payload: {
        ref: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        eventName: "push",
      },
    });
    expect(result).toEqual({
      handled: true,
      message: "Queued re-assessment of acme/app.",
      jobIds: ["job-1"],
    });
  });

  it("resolves a renamed repository by its stable id and heals the stored name", async () => {
    const sha = "c".repeat(40);
    findProjectsByGithubRepoId.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        fullName: "acme/old-name",
        repoId: 42,
        defaultBranch: "main",
      },
    ]);
    enqueueAssessmentJob.mockResolvedValue({ id: "job-renamed" });

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { id: 42, full_name: "acme/new-name" },
        ref: "refs/heads/main",
        after: sha,
      },
      "delivery-renamed",
    );

    expect(findProjectsByGithubRepoId).toHaveBeenCalledWith({}, 42);
    expect(recordProjectRepositoryIdentity).toHaveBeenCalledWith({}, "p1", {
      repoId: 42,
      fullName: "acme/new-name",
    });
    expect(enqueueAssessmentJob).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "p1",
        idempotencyKey: "delivery-renamed:p1",
      }),
    );
    expect(result.handled).toBe(true);
  });

  it("backfills the repository id for a legacy project matched by name", async () => {
    const sha = "d".repeat(40);
    findProjectsByGithubFullName.mockResolvedValue([
      { id: "p1", orgId: "org-1", fullName: "acme/app", defaultBranch: "main" },
    ]);
    enqueueAssessmentJob.mockResolvedValue({ id: "job-legacy" });

    await handleGitHubWebhookEvent(
      "push",
      {
        repository: { id: 42, full_name: "acme/app" },
        ref: "refs/heads/main",
        after: sha,
      },
      "delivery-legacy",
    );

    expect(findProjectsByGithubRepoId).toHaveBeenCalledWith({}, 42);
    expect(recordProjectRepositoryIdentity).toHaveBeenCalledWith({}, "p1", {
      repoId: 42,
      fullName: "acme/app",
    });
  });

  it("never routes to or rebinds a same-named project bound to another repository", async () => {
    // acme/app was renamed away (id 7) and a new repository took its name (id 42).
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        fullName: "acme/app",
        repoId: 7,
        defaultBranch: "main",
      },
    ]);

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { id: 42, full_name: "acme/app" },
        ref: "refs/heads/main",
        after: "f".repeat(40),
      },
      "delivery-impostor",
    );

    expect(result.handled).toBe(false);
    expect(recordProjectRepositoryIdentity).not.toHaveBeenCalled();
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("keeps delivering to a legacy row in another org once one row has the id", async () => {
    findProjectsByGithubRepoId.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        fullName: "acme/app",
        repoId: 42,
        defaultBranch: "main",
        installationId: 9,
      },
    ]);
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        fullName: "acme/app",
        repoId: 42,
        defaultBranch: "main",
        installationId: 9,
      },
      {
        id: "p2",
        orgId: "org-2",
        fullName: "acme/app",
        defaultBranch: "main",
        installationId: 9,
      },
    ]);
    enqueueAssessmentJob.mockResolvedValue({ id: "job-shared" });

    await handleGitHubWebhookEvent(
      "push",
      {
        installation: { id: 9 },
        repository: { id: 42, full_name: "acme/app" },
        ref: "refs/heads/main",
        after: "a".repeat(40),
      },
      "delivery-shared",
    );

    expect(enqueueAssessmentJob).toHaveBeenCalledTimes(2);
    expect(recordProjectRepositoryIdentity).toHaveBeenCalledTimes(1);
    expect(recordProjectRepositoryIdentity).toHaveBeenCalledWith({}, "p2", {
      repoId: 42,
      fullName: "acme/app",
    });
  });

  it("still runs the delivery when recording the identity fails", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      { id: "p1", orgId: "org-1", fullName: "acme/app", defaultBranch: "main" },
    ]);
    recordProjectRepositoryIdentity.mockRejectedValue(
      new Error("duplicate key value violates unique constraint"),
    );
    enqueueAssessmentJob.mockResolvedValue({ id: "job-heal-failed" });

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { id: 42, full_name: "acme/app" },
        ref: "refs/heads/main",
        after: "9".repeat(40),
      },
      "delivery-heal-failed",
    );

    expect(enqueueAssessmentJob).toHaveBeenCalledTimes(1);
    expect(result.handled).toBe(true);
  });

  it("does not rewrite an unchanged identity", async () => {
    const sha = "e".repeat(40);
    findProjectsByGithubRepoId.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        fullName: "acme/app",
        repoId: 42,
        defaultBranch: "main",
      },
    ]);
    enqueueAssessmentJob.mockResolvedValue({ id: "job-same" });

    await handleGitHubWebhookEvent(
      "push",
      {
        repository: { id: 42, full_name: "acme/app" },
        ref: "refs/heads/main",
        after: sha,
      },
      "delivery-same",
    );

    expect(recordProjectRepositoryIdentity).not.toHaveBeenCalled();
  });

  describe("with the GitHub App, a payload that disagrees with the stored repo", () => {
    const sha = "f".repeat(40);
    const stored = {
      id: "p1",
      orgId: "org-1",
      fullName: "acme/new-name",
      repoId: 42,
      defaultBranch: "trunk",
      installationId: 7,
    };
    const replayedPush = () =>
      handleGitHubWebhookEvent(
        "push",
        {
          repository: {
            id: 42,
            full_name: "acme/old-name",
            default_branch: "main",
          },
          installation: { id: 7 },
          ref: "refs/heads/trunk",
          after: sha,
        },
        "delivery-replayed",
      );

    beforeEach(() => {
      appConfigured.mockReturnValue(true);
      findProjectsByGithubRepoId.mockResolvedValue([stored]);
      enqueueAssessmentJob.mockResolvedValue({ id: "job-replayed" });
    });

    it("keeps the stored name and branch when GitHub confirms them (a replay)", async () => {
      repositoryRequest.mockResolvedValue({
        data: { full_name: "acme/new-name", default_branch: "trunk" },
      });

      const result = await replayedPush();

      expect(repositoryRequest).toHaveBeenCalledWith(
        "GET /repositories/{repository_id}",
        { repository_id: 42 },
      );
      expect(recordProjectRepositoryIdentity).not.toHaveBeenCalled();
      expect(recordProjectDefaultBranch).not.toHaveBeenCalled();
      expect(result.jobIds).toEqual(["job-replayed"]);
    });

    it("writes what GitHub reports, not the payload", async () => {
      repositoryRequest.mockResolvedValue({
        data: { full_name: "acme/newest-name", default_branch: "trunk" },
      });

      await replayedPush();

      expect(recordProjectRepositoryIdentity).toHaveBeenCalledWith({}, "p1", {
        repoId: 42,
        fullName: "acme/newest-name",
      });
      expect(recordProjectDefaultBranch).not.toHaveBeenCalled();
    });

    it("writes nothing but still queues the scan when GitHub cannot be reached", async () => {
      repositoryRequest.mockRejectedValue(new Error("502"));

      const result = await replayedPush();

      expect(recordProjectRepositoryIdentity).not.toHaveBeenCalled();
      expect(recordProjectDefaultBranch).not.toHaveBeenCalled();
      expect(result.jobIds).toEqual(["job-replayed"]);
    });
  });

  describe("deployment_status", () => {
    const sha = "b".repeat(40);
    const deployment = (overrides: Record<string, unknown> = {}) => ({
      repository: { full_name: "acme/app" },
      deployment: { sha, ref: "main", environment: "Production" },
      deployment_status: {
        state: "success",
        environment_url: "https://app-abc123.vercel.app/some/path",
      },
      ...overrides,
    });

    beforeEach(() => {
      findProjectsByGithubFullName.mockResolvedValue([
        { id: "p1", orgId: "org-1", defaultBranch: "main" },
      ]);
      latestWebhookJobRef.mockResolvedValue(sha);
      enqueueAssessmentJob.mockResolvedValue({ id: "job-deploy" });
    });

    it("queues an audit tied to the deployed SHA", async () => {
      const result = await handleGitHubWebhookEvent(
        "deployment_status",
        deployment(),
        "delivery-deploy",
      );
      expect(result.handled).toBe(true);
      expect(enqueueAssessmentJob).toHaveBeenCalledWith(
        {
          projectId: "p1",
          trigger: "webhook",
          idempotencyKey: "delivery-deploy:p1",
          payload: {
            ref: sha,
            eventName: "deployment_status",
            deployedSha: sha,
          },
        },
        locked,
      );
      // Check and enqueue share the lock, so no push can land between them.
      expect(latestWebhookJobRef).toHaveBeenCalledWith("p1", locked);
    });

    it("ties a tracked develop branch to its preview, never to production", async () => {
      findProjectsByGithubFullName.mockResolvedValue([
        {
          id: "p1",
          orgId: "org-1",
          defaultBranch: "main",
          github: { trackedBranch: "develop" },
          trackedBranch: "develop",
        },
      ]);
      const deploy = (environment: string) =>
        handleGitHubWebhookEvent(
          "deployment_status",
          deployment({ deployment: { sha, ref: sha, environment } }),
          `delivery-${environment}`,
        );

      await deploy("Production");
      expect(enqueueAssessmentJob).not.toHaveBeenCalled();
      await deploy("Preview");
      expect(enqueueAssessmentJob).toHaveBeenCalledOnce();
    });

    it("ignores a preview deployment of the default branch", async () => {
      await handleGitHubWebhookEvent(
        "deployment_status",
        deployment({ deployment: { sha, ref: sha, environment: "Preview" } }),
        "delivery-preview",
      );
      expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    });

    it("accepts a host that sends the commit SHA as the deployment ref", async () => {
      const result = await handleGitHubWebhookEvent(
        "deployment_status",
        deployment({
          deployment: { sha, ref: sha, environment: "Production" },
        }),
        "delivery-sha-ref",
      );
      expect(result.handled).toBe(true);
      expect(enqueueAssessmentJob).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            deployedSha: sha,
          }),
        }),
        locked,
      );
    });

    it("rejects a SHA ref that is not the deployment's own commit", async () => {
      const result = await handleGitHubWebhookEvent(
        "deployment_status",
        deployment({ deployment: { sha, ref: "c".repeat(40) } }),
        "delivery-other-sha",
      );
      expect(result.handled).toBe(false);
      expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    });

    it("remembers the deployment on the project for manual runs", async () => {
      await handleGitHubWebhookEvent(
        "deployment_status",
        deployment(),
        "delivery-remember",
      );
      expect(recordProjectLastDeployment).toHaveBeenCalledWith(
        expect.anything(),
        "p1",
        sha,
      );
    });

    it.each([
      [
        "a non-success state",
        {
          deployment_status: {
            state: "pending",
            environment_url: "https://x.vercel.app",
          },
        },
      ],
      [
        "a preview branch",
        { deployment: { sha, ref: "feature/x", environment: "Production" } },
      ],
      [
        "an invalid SHA",
        { deployment: { sha: "nope", ref: "main", environment: "Production" } },
      ],
    ])("ignores %s", async (_label, overrides) => {
      const result = await handleGitHubWebhookEvent(
        "deployment_status",
        deployment(overrides),
        "delivery-ignored",
      );
      expect(result.handled).toBe(false);
      expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    });

    it.each([
      ["accepts the branch head", sha, true],
      ["refuses an old commit", "c".repeat(40), false],
      ["refuses when GitHub cannot say", null, false],
    ])("with no push received yet, %s", async (_name, head, accepted) => {
      latestWebhookJobRef.mockResolvedValue(null);
      trackedBranchHead.mockResolvedValue(head);
      const result = await handleGitHubWebhookEvent(
        "deployment_status",
        deployment(),
        "delivery-first",
      );
      expect(result.handled).toBe(accepted);
      expect(enqueueAssessmentJob).toHaveBeenCalledTimes(accepted ? 1 : 0);
    });

    it("ignores a deployment of a commit a newer push replaced", async () => {
      latestWebhookJobRef.mockResolvedValue("c".repeat(40));
      const result = await handleGitHubWebhookEvent(
        "deployment_status",
        deployment(),
        "delivery-stale",
      );
      expect(result.handled).toBe(false);
      expect(result.message).toMatch(/not the latest pushed commit/);
      expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    });
  });

  describe("tracked branch", () => {
    const sha = "d".repeat(40);

    it("accepts a push to the tracked branch when it differs from the default", async () => {
      findProjectsByGithubFullName.mockResolvedValue([
        {
          id: "p1",
          orgId: "org-1",
          defaultBranch: "main",
          trackedBranch: "develop",
        },
      ]);
      enqueueAssessmentJob.mockResolvedValue({ id: "job-tracked" });

      const result = await handleGitHubWebhookEvent(
        "push",
        {
          repository: { full_name: "acme/app" },
          ref: "refs/heads/develop",
          after: sha,
        },
        "delivery-tracked",
      );

      expect(result.handled).toBe(true);
      expect(enqueueAssessmentJob).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ ref: sha, eventName: "push" }),
        }),
      );
    });

    it("ignores a push to the default branch once another branch is tracked", async () => {
      findProjectsByGithubFullName.mockResolvedValue([
        {
          id: "p1",
          orgId: "org-1",
          defaultBranch: "main",
          trackedBranch: "develop",
        },
      ]);

      const result = await handleGitHubWebhookEvent(
        "push",
        {
          repository: { full_name: "acme/app" },
          ref: "refs/heads/main",
          after: sha,
        },
        "delivery-main-ignored",
      );

      expect(result.handled).toBe(false);
      expect(result.message).toMatch(/tracked branch \(develop\)/);
      expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    });

    it("ties a deployment of the tracked branch, not of the default branch", async () => {
      findProjectsByGithubFullName.mockResolvedValue([
        {
          id: "p1",
          orgId: "org-1",
          defaultBranch: "main",
          trackedBranch: "develop",
        },
      ]);
      latestWebhookJobRef.mockResolvedValue(sha);
      enqueueAssessmentJob.mockResolvedValue({ id: "job-deploy" });
      const payload = (ref: string) => ({
        repository: { full_name: "acme/app" },
        deployment: { sha, ref },
        deployment_status: {
          state: "success",
          environment_url: "https://develop-abc.vercel.app",
        },
      });

      const tracked = await handleGitHubWebhookEvent(
        "deployment_status",
        payload("develop"),
        "delivery-dep-develop",
      );
      expect(tracked.handled).toBe(true);

      enqueueAssessmentJob.mockClear();
      const other = await handleGitHubWebhookEvent(
        "deployment_status",
        payload("main"),
        "delivery-dep-main",
      );
      expect(other.handled).toBe(false);
      expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    });
  });

  it("ignores push events to a non-default branch", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        defaultBranch: "main",
      },
    ]);

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { full_name: "acme/app" },
        ref: "refs/heads/feature/foo",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-feature",
    );

    expect(result.handled).toBe(false);
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    // A feature branch must not consume the project webhook rate limit.
    expect(assertRateLimit).not.toHaveBeenCalled();
  });

  it("ignores a branch-deletion push with an all-zero after SHA", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        defaultBranch: "main",
      },
    ]);

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { full_name: "acme/app" },
        ref: "refs/heads/main",
        deleted: true,
        after: "0000000000000000000000000000000000000000",
      },
      "delivery-delete",
    );

    expect(result.handled).toBe(false);
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("accepts a webhook with a matching installation id", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        defaultBranch: "main",
        installationId: 12345,
      },
    ]);
    enqueueAssessmentJob.mockResolvedValue({ id: "job-install-match" });

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        installation: { id: 12345 },
        repository: { full_name: "acme/app" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-install-match",
    );

    expect(result.handled).toBe(true);
    expect(enqueueAssessmentJob).toHaveBeenCalled();
  });

  it("rejects a webhook with a foreign installation id on a same-named project", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        defaultBranch: "main",
        installationId: 12345,
      },
    ]);

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        installation: { id: 99999 },
        repository: { full_name: "acme/app" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-foreign-install",
    );

    expect(result.handled).toBe(false);
    expect(result.message).toMatch(/Installation id mismatch/);
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("routes a shared repo to the project bound to the delivery installation", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      { id: "p1", orgId: "org-1", installationId: 11111 },
      { id: "p2", orgId: "org-2", installationId: 22222 },
    ]);
    enqueueAssessmentJob.mockResolvedValue({ id: "job-2" });

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        installation: { id: 22222 },
        repository: { full_name: "acme/app", default_branch: "main" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-shared",
    );

    expect(result.handled).toBe(true);
    expect(enqueueAssessmentJob).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p2" }),
    );
  });

  it("queues every project bound to the delivery installation", async () => {
    // A personal org and a team org of one account share its installation.
    findProjectsByGithubFullName.mockResolvedValue([
      { id: "p1", orgId: "org-1", installationId: 22222 },
      { id: "p2", orgId: "org-2", installationId: 22222 },
      { id: "p3", orgId: "org-3", installationId: 33333 },
    ]);
    enqueueAssessmentJob.mockImplementation(
      async (input: { projectId: string }) => ({
        id: `job-${input.projectId}`,
      }),
    );

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        installation: { id: 22222 },
        repository: { full_name: "acme/app", default_branch: "main" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-fan-out",
    );

    expect(result).toEqual({
      handled: true,
      message: "Queued re-assessment of acme/app.",
      jobIds: ["job-p1", "job-p2"],
    });
    expect(enqueueAssessmentJob).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "p2",
        idempotencyKey: "delivery-fan-out:p2",
      }),
    );
    expect(enqueueAssessmentJob).toHaveBeenCalledTimes(2);
  });

  it("rejects an installation-less delivery for a repo connected in two orgs", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      { id: "p1", orgId: "org-1", installationId: 11111 },
      { id: "p2", orgId: "org-2" },
    ]);

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { full_name: "acme/app" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-ambiguous",
    );

    expect(result.handled).toBe(false);
    expect(result.message).toMatch(/Ambiguous project/);
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("rejects a delivery whose installation matches an unbound same-named row", async () => {
    // Old code picked the arbitrary row and skipped the installation check
    // when it had no installationId — scanning the wrong tenant.
    findProjectsByGithubFullName.mockResolvedValue([
      { id: "p1", orgId: "org-1" },
    ]);

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        installation: { id: 99999 },
        repository: { full_name: "acme/app" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-unbound",
    );

    expect(result.handled).toBe(false);
    expect(result.message).toMatch(/Installation id mismatch/);
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("enqueues a push to the live default branch and persists a rename", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        defaultBranch: "main",
      },
    ]);
    recordProjectDefaultBranch.mockResolvedValue("master");
    enqueueAssessmentJob.mockResolvedValue({ id: "job-rename" });

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { full_name: "acme/app", default_branch: "master" },
        ref: "refs/heads/master",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-rename",
    );

    expect(result.handled).toBe(true);
    // Atomic compare-and-set: single conditional UPDATE, then fresh read for
    // the authority decision.
    expect(recordProjectDefaultBranch).toHaveBeenCalledWith(
      expect.anything(),
      "p1",
      "master",
    );
    expect(enqueueAssessmentJob).toHaveBeenCalled();
  });

  it("ignores a push to the stale stored default after GitHub renamed it", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        defaultBranch: "main",
      },
    ]);
    recordProjectDefaultBranch.mockResolvedValue("master");

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { full_name: "acme/app", default_branch: "master" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-stale-main",
    );

    expect(result.handled).toBe(false);
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
    // Authority is decided on the post-write row (master), so the stale-main
    // push is ignored even though the stored branch was main at read time.
    expect(recordProjectDefaultBranch).toHaveBeenCalledWith(
      expect.anything(),
      "p1",
      "master",
    );
  });

  it("skips the conditional write when the stored branch already matches", async () => {
    findProjectsByGithubFullName.mockResolvedValue([
      {
        id: "p1",
        orgId: "org-1",
        defaultBranch: "main",
      },
    ]);
    enqueueAssessmentJob.mockResolvedValue({ id: "job-same" });

    const result = await handleGitHubWebhookEvent(
      "push",
      {
        repository: { full_name: "acme/app", default_branch: "main" },
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      "delivery-same",
    );

    expect(result.handled).toBe(true);
    expect(recordProjectDefaultBranch).not.toHaveBeenCalled();
    expect(enqueueAssessmentJob).toHaveBeenCalled();
  });

  it("ignores unsupported events without enqueuing work", async () => {
    await expect(
      handleGitHubWebhookEvent("ping", { zen: "ok" }),
    ).resolves.toEqual({
      handled: false,
      message: "Ignored event ping",
    });
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("rejects non-object payloads", async () => {
    await expect(handleGitHubWebhookEvent("push", null)).resolves.toEqual({
      handled: false,
      message: "Invalid payload",
    });
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("rejects events without a repository", async () => {
    await expect(
      handleGitHubWebhookEvent("push", {
        ref: "refs/heads/main",
        after: "a".repeat(40),
      }),
    ).resolves.toEqual({
      handled: false,
      message: "No repository in payload",
    });
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });

  it("ignores repositories with no connected project", async () => {
    findProjectsByGithubFullName.mockResolvedValue([]);
    await expect(
      handleGitHubWebhookEvent(
        "push",
        {
          repository: { full_name: "acme/unknown" },
          ref: "refs/heads/main",
          after: "a".repeat(40),
        },
        "delivery-unknown",
      ),
    ).resolves.toEqual({
      handled: false,
      message: "No connected project for acme/unknown",
    });
    expect(enqueueAssessmentJob).not.toHaveBeenCalled();
  });
});

describe("isWebhookConfigured", () => {
  it("reflects the webhook secret", async () => {
    const { isWebhookConfigured } = await import("./webhook");
    delete process.env.GITHUB_WEBHOOK_SECRET;
    expect(isWebhookConfigured()).toBe(false);
    process.env.GITHUB_WEBHOOK_SECRET = "secret";
    expect(isWebhookConfigured()).toBe(true);
  });
});
