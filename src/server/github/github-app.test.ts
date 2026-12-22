import { Octokit } from "@octokit/rest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertProductionGitHubApp,
  createInstallationAccessToken,
  githubAppInstallUrl,
  isGitHubAppConfigured,
  listReposViaInstallations,
  resolveUserInstallationForRepo,
} from "./github-app";

const paginate = vi.fn();
const getRepoInstallation = vi.fn();

const appAuth = vi.hoisted(() => vi.fn());
const createAppAuth = vi.hoisted(() => vi.fn(() => appAuth));
vi.mock("@octokit/auth-app", () => ({ createAppAuth }));

vi.mock("@octokit/rest", () => ({
  Octokit: vi.fn(function MockOctokit(this: {
    paginate: typeof paginate;
    rest: {
      apps: {
        listInstallationsForAuthenticatedUser: ReturnType<typeof vi.fn>;
        listInstallationReposForAuthenticatedUser: ReturnType<typeof vi.fn>;
        getRepoInstallation: typeof getRepoInstallation;
      };
    };
  }) {
    this.paginate = paginate;
    this.rest = {
      apps: {
        listInstallationsForAuthenticatedUser: vi.fn(),
        listInstallationReposForAuthenticatedUser: vi.fn(),
        getRepoInstallation,
      },
    };
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  paginate.mockReset();
  getRepoInstallation.mockReset();
});

beforeEach(() => {
  appAuth.mockReset().mockResolvedValue({ token: "app-jwt" });
});

function stubAppCredentials() {
  vi.stubEnv("GITHUB_APP_ID", "12345");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "key");
}

const notFound = Object.assign(new Error("Not Found"), { status: 404 });

describe("GitHub App configuration", () => {
  it("detects when App credentials are present", () => {
    vi.stubEnv("GITHUB_APP_ID", "12345");
    vi.stubEnv(
      "GITHUB_APP_PRIVATE_KEY",
      "-----BEGIN RSA PRIVATE KEY-----\\nabc\\n-----END RSA PRIVATE KEY-----",
    );
    expect(isGitHubAppConfigured()).toBe(true);
  });

  it("is not configured without App credentials", () => {
    vi.stubEnv("GITHUB_APP_ID", "");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
    expect(isGitHubAppConfigured()).toBe(false);
  });

  it("builds an App install URL from GITHUB_APP_SLUG", () => {
    vi.stubEnv("GITHUB_APP_SLUG", "complyloop");
    expect(githubAppInstallUrl()).toBe(
      "https://github.com/apps/complyloop/installations/new",
    );
  });

  it("has no install URL when the slug is unset", () => {
    vi.stubEnv("GITHUB_APP_SLUG", "");
    expect(githubAppInstallUrl()).toBeUndefined();
  });

  it("requires App credentials in production when GitHub auth is configured", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("E2E_AUTH_ENABLED", "");
    vi.stubEnv("AUTH_SECRET", "secret");
    vi.stubEnv("AUTH_GITHUB_ID", "client");
    vi.stubEnv("AUTH_GITHUB_SECRET", "client-secret");
    vi.stubEnv("GITHUB_APP_ID", "");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
    expect(() => assertProductionGitHubApp()).toThrow(/GITHUB_APP_ID/);
  });

  it("skips App enforcement under the e2e harness", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("E2E_AUTH_ENABLED", "1");
    vi.stubEnv("E2E_PROD_HARNESS", "1");
    vi.stubEnv("AUTH_SECRET", "secret");
    vi.stubEnv("AUTH_GITHUB_ID", "client");
    vi.stubEnv("AUTH_GITHUB_SECRET", "client-secret");
    vi.stubEnv("GITHUB_APP_ID", "");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
    expect(() => assertProductionGitHubApp()).not.toThrow();
  });

  it("refuses the harness in production without the Playwright acknowledgement", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("E2E_AUTH_ENABLED", "1");
    vi.stubEnv("E2E_PROD_HARNESS", "");
    vi.stubEnv("AUTH_SECRET", "secret");
    vi.stubEnv("AUTH_GITHUB_ID", "client");
    vi.stubEnv("AUTH_GITHUB_SECRET", "client-secret");
    vi.stubEnv("GITHUB_APP_ID", "");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
    expect(() => assertProductionGitHubApp()).toThrow(/E2E_PROD_HARNESS/);
  });

  it("allows production when App credentials are set", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("AUTH_SECRET", "secret");
    vi.stubEnv("AUTH_GITHUB_ID", "client");
    vi.stubEnv("AUTH_GITHUB_SECRET", "client-secret");
    vi.stubEnv("GITHUB_APP_ID", "99");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "key");
    expect(() => assertProductionGitHubApp()).not.toThrow();
  });
});

describe("resolveUserInstallationForRepo", () => {
  it("rejects a claimed installation that is not on the user account", async () => {
    stubAppCredentials();
    paginate.mockResolvedValueOnce([{ id: 11 }, { id: 22 }]);

    await expect(
      resolveUserInstallationForRepo({
        userAccessToken: "user-token",
        fullName: "acme/shop",
        claimedInstallationId: 999,
      }),
    ).rejects.toThrow(/not available on your account/);
    expect(getRepoInstallation).not.toHaveBeenCalled();
  });

  it("accepts a claimed installation that is the repo's installation", async () => {
    stubAppCredentials();
    paginate.mockResolvedValueOnce([{ id: 11 }, { id: 22 }]);
    getRepoInstallation.mockResolvedValueOnce({ data: { id: 22 } });

    await expect(
      resolveUserInstallationForRepo({
        userAccessToken: "user-token",
        fullName: "acme/shop",
        claimedInstallationId: 22,
      }),
    ).resolves.toBe(22);
    expect(getRepoInstallation).toHaveBeenCalledWith({
      owner: "acme",
      repo: "shop",
    });
    expect(vi.mocked(Octokit)).toHaveBeenLastCalledWith(
      expect.objectContaining({ auth: "app-jwt" }),
    );
  });

  it("rejects a claimed installation that is not the repo's installation", async () => {
    stubAppCredentials();
    paginate.mockResolvedValueOnce([{ id: 11 }, { id: 22 }]);
    getRepoInstallation.mockResolvedValueOnce({ data: { id: 22 } });

    await expect(
      resolveUserInstallationForRepo({
        userAccessToken: "user-token",
        fullName: "acme/shop",
        claimedInstallationId: 11,
      }),
    ).rejects.toThrow(/not accessible via the selected/);
  });

  it("resolves the repo's installation when it is one of the user's", async () => {
    stubAppCredentials();
    paginate.mockResolvedValueOnce([{ id: 11 }, { id: 22 }]);
    getRepoInstallation.mockResolvedValueOnce({ data: { id: 22 } });

    await expect(
      resolveUserInstallationForRepo({
        userAccessToken: "user-token",
        fullName: "Acme/Shop",
      }),
    ).resolves.toBe(22);
  });

  it("refuses a repo installed under someone else's installation", async () => {
    stubAppCredentials();
    paginate.mockResolvedValueOnce([{ id: 11 }]);
    getRepoInstallation.mockResolvedValueOnce({ data: { id: 99 } });

    await expect(
      resolveUserInstallationForRepo({
        userAccessToken: "user-token",
        fullName: "acme/shop",
      }),
    ).rejects.toThrow(/not available via your GitHub App installations/);
  });

  it("fails when the App is not installed on the repo", async () => {
    stubAppCredentials();
    paginate.mockResolvedValueOnce([{ id: 11 }]);
    getRepoInstallation.mockRejectedValueOnce(notFound);

    await expect(
      resolveUserInstallationForRepo({
        userAccessToken: "user-token",
        fullName: "acme/shop",
      }),
    ).rejects.toThrow(/not available via your GitHub App installations/);
  });

  it("fails when the user has no installations", async () => {
    paginate.mockResolvedValueOnce([]);

    await expect(
      resolveUserInstallationForRepo({
        userAccessToken: "user-token",
        fullName: "acme/shop",
      }),
    ).rejects.toThrow(/No GitHub App installations found/);
  });
});

describe("listReposViaInstallations", () => {
  const repo = (name: string) => ({
    id: name.length,
    full_name: `acme/${name}`,
    name,
    private: false,
    default_branch: "main",
    description: null,
    permissions: { push: true },
  });

  it("lists once and filters each query in memory", async () => {
    paginate
      .mockResolvedValueOnce([{ id: 1 }])
      .mockResolvedValueOnce([repo("shop"), repo("shopfront"), repo("blog")]);
    const token = `token-${Date.now()}-a`;

    const first = await listReposViaInstallations({
      userAccessToken: token,
      q: "sh",
    });
    const second = await listReposViaInstallations({
      userAccessToken: token,
      q: "shopf",
    });

    expect(first.map((r) => r.fullName)).toEqual([
      "acme/shop",
      "acme/shopfront",
    ]);
    expect(second.map((r) => r.fullName)).toEqual(["acme/shopfront"]);
    expect(paginate).toHaveBeenCalledTimes(2);
  });

  it("shares one listing between concurrent queries", async () => {
    let release: (rows: unknown[]) => void = () => {};
    paginate
      .mockResolvedValueOnce([{ id: 1 }])
      .mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const token = `token-${Date.now()}-c`;

    const first = listReposViaInstallations({ userAccessToken: token, q: "s" });
    const second = listReposViaInstallations({
      userAccessToken: token,
      q: "sh",
    });
    await vi.waitFor(() => expect(paginate).toHaveBeenCalledTimes(2));
    release([repo("shop")]);

    expect((await first).map((r) => r.fullName)).toEqual(["acme/shop"]);
    expect((await second).map((r) => r.fullName)).toEqual(["acme/shop"]);
    expect(paginate).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failed listing", async () => {
    paginate
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce([{ id: 1 }])
      .mockResolvedValueOnce([repo("shop")]);
    const token = `token-${Date.now()}-d`;

    await expect(
      listReposViaInstallations({ userAccessToken: token }),
    ).rejects.toThrow(/GitHub App installation API error/);
    const repos = await listReposViaInstallations({ userAccessToken: token });
    expect(repos.map((r) => r.fullName)).toEqual(["acme/shop"]);
  });

  it("starts page 2 of a search where page 1 ended", async () => {
    paginate
      .mockResolvedValueOnce([{ id: 1 }])
      .mockResolvedValueOnce(["x1", "b1", "x2", "x3"].map(repo));
    const token = `token-${Date.now()}-b`;

    const page1 = await listReposViaInstallations({
      userAccessToken: token,
      q: "x",
      perPage: 2,
      page: 1,
    });
    const page2 = await listReposViaInstallations({
      userAccessToken: token,
      q: "x",
      perPage: 2,
      page: 2,
    });

    expect(page1.map((r) => r.fullName)).toEqual(["acme/x1", "acme/x2"]);
    expect(page2.map((r) => r.fullName)).toEqual(["acme/x3"]);
  });
});

describe("createInstallationAccessToken", () => {
  const token = (name: string, minutes: number) => ({
    token: name,
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  });

  it("shares one client and renews a token that would end during a job", async () => {
    stubAppCredentials();
    vi.stubEnv("GITHUB_APP_ID", "777");
    createAppAuth.mockClear();
    appAuth.mockResolvedValueOnce(token("kept", 50));
    await expect(createInstallationAccessToken(1)).resolves.toBe("kept");
    expect(appAuth).toHaveBeenCalledTimes(1);

    appAuth
      .mockResolvedValueOnce(token("ending", 20))
      .mockResolvedValueOnce(token("new", 60));
    await expect(createInstallationAccessToken(1)).resolves.toBe("new");
    expect(appAuth).toHaveBeenLastCalledWith(
      expect.objectContaining({ refresh: true }),
    );
    expect(createAppAuth).toHaveBeenCalledTimes(1);
  });
});
