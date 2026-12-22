import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { testProject } from "@/test-fixtures/project";

const isoClone = vi.hoisted(() => vi.fn());
const isoInit = vi.hoisted(() => vi.fn());
const isoFetch = vi.hoisted(() => vi.fn());
const isoCheckout = vi.hoisted(() => vi.fn());
const httpRequest = vi.hoisted(() => vi.fn());

vi.mock("isomorphic-git", () => ({
  default: {
    clone: (...args: unknown[]) => isoClone(...args),
    init: (...args: unknown[]) => isoInit(...args),
    fetch: (...args: unknown[]) => isoFetch(...args),
    checkout: (...args: unknown[]) => isoCheckout(...args),
  },
}));

vi.mock("isomorphic-git/http/node", () => ({
  default: { request: (...args: unknown[]) => httpRequest(...args) },
}));

import { refForProjectCheckout } from "../github/tracked-branch";
import { withFixtureCheckout } from "./fixture-checkout";
import { assertCheckoutQuota } from "./monitor";
import {
  parseCheckoutRef,
  withProjectCheckout,
  withRepoCheckout,
} from "./repo-checkout";

const previousEnabled = process.env.E2E_AUTH_ENABLED;
const previousRoot = process.env.E2E_FIXTURE_ROOT;
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (previousEnabled === undefined) delete process.env.E2E_AUTH_ENABLED;
  else process.env.E2E_AUTH_ENABLED = previousEnabled;
  if (previousRoot === undefined) delete process.env.E2E_FIXTURE_ROOT;
  else process.env.E2E_FIXTURE_ROOT = previousRoot;
  isoClone.mockReset();
  isoInit.mockReset();
  isoFetch.mockReset();
  isoCheckout.mockReset();
  httpRequest.mockReset();
  vi.useRealTimers();
});

function basicAuth(token: string): string {
  return `Basic ${Buffer.from(`x-access-token:${token}`, "utf8").toString("base64")}`;
}

describe("withFixtureCheckout", () => {
  it("runs against a copy so mutations do not touch the fixture", async () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-src-"));
    tempDirs.push(fixture);
    fs.writeFileSync(path.join(fixture, "App.tsx"), "export const A = 1;\n");

    process.env.E2E_AUTH_ENABLED = "1";
    process.env.E2E_FIXTURE_ROOT = fixture;

    await withFixtureCheckout(async (rootPath) => {
      expect(rootPath).not.toBe(fixture);
      expect(fs.readFileSync(path.join(rootPath, "App.tsx"), "utf8")).toContain(
        "export const A",
      );
      fs.writeFileSync(path.join(rootPath, "App.tsx"), "mutated\n");
    });

    expect(fs.readFileSync(path.join(fixture, "App.tsx"), "utf8")).toBe(
      "export const A = 1;\n",
    );
  });

  it("withProjectCheckout uses the fixture when the harness is on", async () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-src-"));
    tempDirs.push(fixture);
    fs.writeFileSync(
      path.join(fixture, "Bad.tsx"),
      "export const Bad = () => null;\n",
    );
    process.env.E2E_AUTH_ENABLED = "1";
    process.env.E2E_FIXTURE_ROOT = fixture;

    const seen = await withProjectCheckout(
      {
        id: "p1",
        name: "sample",
        source: "github",
        orgId: "org-test",
        createdAt: "2026-01-01T00:00:00.000Z",
        github: {
          fullName: "e2e/sample-app",
          defaultBranch: "main",
          private: false,
        },
      },
      async (rootPath) => fs.existsSync(path.join(rootPath, "Bad.tsx")),
    );
    expect(seen).toBe(true);
  });
});

describe("parseCheckoutRef", () => {
  it("accepts commit SHAs and plain branch names", () => {
    expect(parseCheckoutRef("abc1234")).toBe("abc1234");
    expect(parseCheckoutRef("0123456789abcdef0123456789abcdef01234567")).toBe(
      "0123456789abcdef0123456789abcdef01234567",
    );
    expect(parseCheckoutRef("main")).toBe("main");
    expect(parseCheckoutRef("feature/my-branch_v2.1")).toBe(
      "feature/my-branch_v2.1",
    );
  });

  it("rejects flag-injection and malformed refs", () => {
    for (const ref of [
      "--upload-pack=touch pwned",
      "--upload-pack=id",
      "-h",
      "feature branch",
      "main\ncheckout evil",
      "",
      "/etc/passwd",
      "..",
      "feature/../evil",
      "branch.lock",
      "branch/",
      "refs/heads/main@{1}",
    ]) {
      expect(() => parseCheckoutRef(ref)).toThrow(PublicError);
    }
  });

  it("withRepoCheckout rejects a malicious ref before cloning", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    await expect(
      withRepoCheckout(
        { fullName: "o/r", accessToken: "token", ref: "--upload-pack=id" },
        async () => "unreached",
      ),
    ).rejects.toBeInstanceOf(PublicError);
    expect(isoClone).not.toHaveBeenCalled();
  });

  it("withRepoCheckout fetches a commit alone, with the token in a header", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const result = await withRepoCheckout(
      { fullName: "octo/repo", accessToken: "ghs_secret", ref: sha },
      async () => "done",
    );
    expect(result).toBe("done");
    expect(isoClone).not.toHaveBeenCalled();
    expect(isoInit).toHaveBeenCalledTimes(1);
    expect(isoFetch).toHaveBeenCalledTimes(1);
    expect(isoFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://github.com/octo/repo.git",
        ref: sha,
        depth: 1,
        singleBranch: true,
        headers: { Authorization: basicAuth("ghs_secret") },
      }),
    );
    const fetchArgs = isoFetch.mock.calls[0]?.[0] as { url: string };
    expect(fetchArgs.url).not.toContain("ghs_secret");
    expect(isoCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ ref: sha }),
    );
  });

  it("withRepoCheckout clones a branch alone", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    await withRepoCheckout(
      { fullName: "octo/repo", accessToken: "tok", ref: "release/1.2" },
      async () => undefined,
    );
    expect(isoClone).toHaveBeenCalledTimes(1);
    expect(isoClone).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://github.com/octo/repo.git",
        ref: "release/1.2",
        depth: 1,
        singleBranch: true,
        headers: { Authorization: basicAuth("tok") },
      }),
    );
    expect(isoFetch).not.toHaveBeenCalled();
  });

  it("withRepoCheckout maps an unknown branch to ref_not_found", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    isoClone.mockRejectedValue(
      Object.assign(new Error("Could not find gone-branch."), {
        code: "NotFoundError",
      }),
    );
    await expect(
      withRepoCheckout(
        { fullName: "octo/repo", accessToken: "tok", ref: "gone-branch" },
        async () => "unreached",
      ),
    ).rejects.toMatchObject({ code: "ref_not_found" });
  });

  it("withRepoCheckout maps a commit missing after the fetch to ref_not_found", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    isoCheckout.mockRejectedValue(
      Object.assign(new Error("Failed to checkout"), {
        code: "CommitNotFetchedError",
      }),
    );
    await expect(
      withRepoCheckout(
        {
          fullName: "octo/repo",
          accessToken: "tok",
          ref: "1111111111111111111111111111111111111111",
        },
        async () => "unreached",
      ),
    ).rejects.toMatchObject({ code: "ref_not_found" });
  });

  it("withRepoCheckout does not report a disk error as a missing commit", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    isoCheckout.mockRejectedValue(
      Object.assign(new Error("ENOSPC: no space left on device"), {
        code: "ENOSPC",
      }),
    );
    await expect(
      withRepoCheckout(
        {
          fullName: "octo/repo",
          accessToken: "tok",
          ref: "1111111111111111111111111111111111111111",
        },
        async () => "unreached",
      ),
    ).rejects.toMatchObject({
      code: "connect",
      message: expect.stringMatching(/ENOSPC/),
    });
  });

  it("withRepoCheckout removes a directory that a timed-out clone recreates", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    vi.useFakeTimers();
    let dir = "";
    let failLate: () => void = () => {};
    isoClone.mockImplementation((options: { dir: string }) => {
      dir = options.dir;
      return new Promise((_, reject) => {
        failLate = () => {
          fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
          reject(new Error("aborted late"));
        };
      });
    });
    const outcome = expect(
      withRepoCheckout(
        { fullName: "octo/repo", accessToken: "tok" },
        async () => "unreached",
      ),
    ).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(120_000);
    await outcome;
    vi.useRealTimers();
    expect(fs.existsSync(dir)).toBe(false);

    failLate();
    expect(fs.existsSync(dir)).toBe(true);
    await vi.waitFor(() => expect(fs.existsSync(dir)).toBe(false));
  });

  it("withRepoCheckout wraps other failures and redacts credentials", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    const token = "gho_secret_token";
    isoClone.mockRejectedValue(
      new Error(
        `fatal: unable to access 'https://x-access-token:${token}@github.com/octo/repo.git/': The requested URL returned error: 401`,
      ),
    );
    let rootPath = "";
    const error = await withRepoCheckout(
      { fullName: "octo/repo", accessToken: "tok", ref: "main" },
      async (root) => {
        rootPath = root;
      },
    ).catch((cause: unknown) => cause);
    expect(rootPath).toBe("");
    expect(error).toBeInstanceOf(PublicError);
    expect((error as Error).message).toMatch(/git clone failed: .*401/);
    expect((error as Error).message).not.toContain(token);
  });

  it("withRepoCheckout aborts the transfer at the deadline", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    httpRequest.mockImplementation(
      (request: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          signal = request.signal;
          request.signal.addEventListener("abort", () =>
            reject(new Error("The operation was aborted")),
          );
        }),
    );
    isoClone.mockImplementation(
      ({ http }: { http: { request: (r: object) => Promise<unknown> } }) =>
        http.request({ url: "https://github.com/octo/repo.git" }),
    );
    const checkout = withRepoCheckout(
      { fullName: "octo/repo", accessToken: "tok" },
      async () => "unreached",
    );
    const outcome = expect(checkout).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(120_000);
    await outcome;
    expect(signal?.aborted).toBe(true);
  });

  it("withRepoCheckout times out a transfer that never settles after the abort", async () => {
    delete process.env.E2E_AUTH_ENABLED;
    vi.useFakeTimers();
    isoClone.mockReturnValue(new Promise(() => {}));
    const checkout = withRepoCheckout(
      { fullName: "octo/repo", accessToken: "tok" },
      async () => "unreached",
    );
    const outcome = expect(checkout).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(120_000);
    await outcome;
  });
});

describe("assertCheckoutQuota", () => {
  const envKeys = [
    "ASSESSMENT_MAX_CHECKOUT_BYTES",
    "ASSESSMENT_MAX_CHECKOUT_FILES",
  ] as const;
  const originalEnv = Object.fromEntries(
    envKeys.map((key) => [key, process.env[key]]),
  ) as Record<(typeof envKeys)[number], string | undefined>;

  afterEach(() => {
    for (const key of envKeys) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("allows an empty tree", async () => {
    process.env.ASSESSMENT_MAX_CHECKOUT_FILES = "10";
    process.env.ASSESSMENT_MAX_CHECKOUT_BYTES = String(1024 * 1024);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "quota-empty-"));
    tempDirs.push(root);
    await expect(assertCheckoutQuota(root)).resolves.toBeUndefined();
  });

  it("counts files across nested directories, ignoring .git", async () => {
    process.env.ASSESSMENT_MAX_CHECKOUT_FILES = "2";
    process.env.ASSESSMENT_MAX_CHECKOUT_BYTES = String(1024 * 1024);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "quota-nested-"));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
    fs.writeFileSync(path.join(root, "a", "one.ts"), "1");
    fs.writeFileSync(path.join(root, "a", "b", "two.ts"), "2");
    fs.mkdirSync(path.join(root, ".git", "objects"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".git", "objects", "pack"),
      "x".repeat(100),
    );
    await expect(assertCheckoutQuota(root)).resolves.toBeUndefined();

    fs.writeFileSync(path.join(root, "a", "b", "three.ts"), "3");
    await expect(assertCheckoutQuota(root)).rejects.toThrow(/assessment quota/);
  });

  it("allows trees within the quota", async () => {
    process.env.ASSESSMENT_MAX_CHECKOUT_FILES = "10";
    process.env.ASSESSMENT_MAX_CHECKOUT_BYTES = String(1024 * 1024);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "quota-ok-"));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1;\n");
    fs.mkdirSync(path.join(root, ".git"));
    fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    await expect(assertCheckoutQuota(root)).resolves.toBeUndefined();
  });

  it("rejects when file count exceeds the quota", async () => {
    process.env.ASSESSMENT_MAX_CHECKOUT_FILES = "1";
    process.env.ASSESSMENT_MAX_CHECKOUT_BYTES = String(1024 * 1024);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "quota-files-"));
    tempDirs.push(root);
    fs.writeFileSync(path.join(root, "one.ts"), "1");
    fs.writeFileSync(path.join(root, "two.ts"), "2");
    await expect(assertCheckoutQuota(root)).rejects.toBeInstanceOf(PublicError);
    await expect(assertCheckoutQuota(root)).rejects.toThrow(/assessment quota/);
  });

  it("rejects when byte size exceeds the quota", async () => {
    process.env.ASSESSMENT_MAX_CHECKOUT_FILES = "10";
    process.env.ASSESSMENT_MAX_CHECKOUT_BYTES = "8";
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "quota-bytes-"));
    tempDirs.push(root);
    fs.writeFileSync(path.join(root, "big.txt"), "0123456789");
    await expect(assertCheckoutQuota(root)).rejects.toThrow(/assessment quota/);
  });
});

describe("refForProjectCheckout", () => {
  const github = {
    fullName: "acme/shop",
    defaultBranch: "main",
    private: false,
  };

  it("prefers an explicit ref (a job's commit SHA)", () => {
    const project = testProject({
      github: { ...github, trackedBranch: "develop" },
    });
    expect(refForProjectCheckout(project, "a".repeat(40))).toBe("a".repeat(40));
  });

  it("uses the tracked branch for a manual run", () => {
    const project = testProject({
      github: { ...github, trackedBranch: "develop" },
    });
    expect(refForProjectCheckout(project)).toBe("develop");
  });

  it("falls back to the repository default when nothing is tracked", () => {
    expect(refForProjectCheckout(testProject({ github }))).toBeUndefined();
  });
});
