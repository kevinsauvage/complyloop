import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { emptyWorkspaceSlice } from "@complyloop/db/types";

import {
  assertAssessableRoot,
  assertGitHubRepoAssessable,
  deriveProjectName,
  uniqueProjectName,
} from "./connect-github";

const getTree = vi.hoisted(() => vi.fn());
const withRepoCheckout = vi.hoisted(() => vi.fn());

vi.mock("../github/github", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../github/github")>()),
  createOctokit: () => ({ rest: { git: { getTree } } }),
}));

vi.mock("../assessment/repo-checkout", () => ({
  withRepoCheckout: (...args: unknown[]) => withRepoCheckout(...args),
}));

const tempDirs: string[] = [];

afterEach(() => {
  getTree.mockReset();
  withRepoCheckout.mockReset();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("deriveProjectName", () => {
  it("uses the repo segment and sanitizes", () => {
    expect(deriveProjectName("acme/my app!!")).toBe("my-app");
    expect(deriveProjectName("acme/very-long-" + "x".repeat(100)).length).toBe(
      80,
    );
  });

  it("falls back when the name is empty after sanitizing", () => {
    expect(deriveProjectName("acme/@@@")).toBe("project");
    expect(deriveProjectName("")).toBe("project");
  });
});

describe("uniqueProjectName", () => {
  it("returns the desired name when free", () => {
    expect(uniqueProjectName(emptyWorkspaceSlice(), "Shop")).toBe("Shop");
  });

  it("suffixes when taken", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "Shop",
      source: "github",
      orgId: "org-test",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    db.projects.push({
      id: "p2",
      name: "Shop-2",
      source: "github",
      orgId: "org-test",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(uniqueProjectName(db, "Shop")).toBe("Shop-3");
  });
});

describe("assertAssessableRoot", () => {
  it("rejects missing paths and files", () => {
    expect(() =>
      assertAssessableRoot("/tmp/does-not-exist-complyloop"),
    ).toThrow(/does not exist/);
    const file = path.join(os.tmpdir(), `complyloop-file-${Date.now()}`);
    fs.writeFileSync(file, "x");
    tempDirs.push(file);
    expect(() => assertAssessableRoot(file)).toThrow(/not a directory/);
  });

  it("rejects directories without source files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "complyloop-empty-"));
    tempDirs.push(dir);
    expect(() => assertAssessableRoot(dir)).toThrow(/No \.tsx/);
  });

  it("accepts a directory with a tsx file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "complyloop-src-"));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, "App.tsx"), "export const A = 1;\n");
    expect(() => assertAssessableRoot(dir)).not.toThrow();
  });
});

describe("assertGitHubRepoAssessable", () => {
  const input = {
    fullName: "acme/shop",
    accessToken: "ghs_install",
    defaultBranch: "main",
  };
  const blob = (path: string) => ({ path, type: "blob", mode: "100644" });

  it("accepts a repo whose tree lists a source file, without cloning", async () => {
    getTree.mockResolvedValueOnce({
      data: {
        truncated: false,
        tree: [blob("README.md"), blob("src/app/page.tsx")],
      },
    });

    await expect(assertGitHubRepoAssessable(input)).resolves.toBeUndefined();
    expect(getTree).toHaveBeenCalledWith({
      owner: "acme",
      repo: "shop",
      tree_sha: "refs/heads/main",
      recursive: "true",
    });
    expect(withRepoCheckout).not.toHaveBeenCalled();
  });

  it("refuses a complete tree with only tests, stories and vendored code", async () => {
    getTree.mockResolvedValueOnce({
      data: {
        truncated: false,
        tree: [
          blob("src/button.test.tsx"),
          blob("node_modules/react/index.js"),
          { path: "link.tsx", type: "blob", mode: "120000" },
        ],
      },
    });

    await expect(assertGitHubRepoAssessable(input)).rejects.toThrow(/No \.tsx/);
    expect(withRepoCheckout).not.toHaveBeenCalled();
  });

  it("refuses an empty repository", async () => {
    getTree.mockRejectedValueOnce(
      Object.assign(new Error("Git Repository is empty."), { status: 409 }),
    );

    await expect(assertGitHubRepoAssessable(input)).rejects.toThrow(/No \.tsx/);
  });

  it("clones when a truncated tree lists no source", async () => {
    getTree.mockResolvedValueOnce({
      data: { truncated: true, tree: [blob("README.md")] },
    });
    withRepoCheckout.mockResolvedValueOnce(undefined);

    await assertGitHubRepoAssessable(input);
    expect(withRepoCheckout).toHaveBeenCalledWith(
      { fullName: "acme/shop", accessToken: "ghs_install" },
      expect.any(Function),
    );
  });
});
