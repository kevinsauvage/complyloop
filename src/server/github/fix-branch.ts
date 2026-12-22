import "server-only";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { applyEditToText } from "@/ai/patch-apply";
import type { FileEdit } from "@/ai/patch-types";

import {
  createOctokit,
  octokitErrorMessage,
  octokitErrorStatus,
  parseOwnerRepo,
} from "./github";

/** An installation has no ambient git identity. */
const FIX_COMMIT_AUTHOR = {
  name: "ComplyLoop",
  email: "complyloop@noreply.local",
};

const FIX_FILE_MODE = "100644" as const;

export interface FixBranchCommitOptions {
  fullName: string;
  accessToken: string;
  branch: string;
  base: string;
  message: string;
  edits: ReadonlyArray<FileEdit>;
}

export interface FixBranchCommitResult {
  branch: string;
  base: string;
  commitSha: string;
}

/** GitHub omits `content` above ~1 MB; patch targets are bounded, so a missing payload is out of contract. */
async function readFileText(
  octokit: ReturnType<typeof createOctokit>,
  owner: string,
  repo: string,
  filePath: string,
  ref: string,
  fullName: string,
): Promise<string> {
  let data: Awaited<ReturnType<typeof octokit.rest.repos.getContent>>["data"];
  try {
    ({ data } = await octokit.rest.repos.getContent({
      owner,
      repo,
      path: filePath,
      ref,
    }));
  } catch (error) {
    if (octokitErrorStatus(error) === 404) {
      throw new PublicError(
        `File not found in ${fullName} at \`${ref}\`: ${filePath}`,
        "connect",
      );
    }
    throw new PublicError(
      octokitErrorMessage(error, `Could not read ${filePath} from ${fullName}`),
      "connect",
    );
  }
  if (Array.isArray(data) || data.type !== "file") {
    throw new PublicError(`Not a file in ${fullName}: ${filePath}`, "connect");
  }
  if (data.encoding !== "base64" || typeof data.content !== "string") {
    throw new PublicError(
      `Could not read the full contents of ${filePath} (file too large?). Generate the patch again on a smaller module.`,
      "connect",
    );
  }
  return Buffer.from(data.content, "base64").toString("utf8");
}

/** Falls back to the live default branch when the tracked branch was deleted. */
async function resolveBaseCommit(
  octokit: ReturnType<typeof createOctokit>,
  owner: string,
  repo: string,
  base: string,
  fullName: string,
): Promise<{ branch: string; sha: string }> {
  const refSha = async (branch: string): Promise<string | null> => {
    try {
      const { data } = await octokit.rest.git.getRef({
        owner,
        repo,
        ref: `heads/${branch}`,
      });
      return data.object.sha;
    } catch (error) {
      if (octokitErrorStatus(error) === 404) return null;
      throw error;
    }
  };

  const baseSha = await refSha(base);
  if (baseSha) return { branch: base, sha: baseSha };

  const { data: repository } = await octokit.rest.repos.get({ owner, repo });
  const fallback = repository.default_branch;
  const fallbackSha = fallback ? await refSha(fallback) : null;
  if (!fallback || !fallbackSha) {
    throw new PublicError(
      `Base branch \`${base}\` does not exist in ${fullName}.`,
      "ref_not_found",
    );
  }
  return { branch: fallback, sha: fallbackSha };
}

/** GitHub truncates large recursive trees; then only the committed files' parent directories are walked. */
async function resolveExecutablePaths(
  octokit: ReturnType<typeof createOctokit>,
  owner: string,
  repo: string,
  rootTreeSha: string,
  paths: ReadonlyArray<string>,
): Promise<Set<string>> {
  const executable = new Set<string>();
  try {
    const { data } = await octokit.rest.git.getTree({
      owner,
      repo,
      tree_sha: rootTreeSha,
      recursive: "1",
    });
    if (!data.truncated) {
      for (const entry of data.tree) {
        if (entry.type === "blob" && entry.path && entry.mode === "100755") {
          executable.add(entry.path);
        }
      }
      return executable;
    }
  } catch {
    return executable;
  }

  const modeOf = async (filePath: string): Promise<string | undefined> => {
    const segments = filePath.split("/");
    let treeSha = rootTreeSha;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      if (!segment) return undefined;
      const { data } = await octokit.rest.git.getTree({
        owner,
        repo,
        tree_sha: treeSha,
      });
      const entry = data.tree.find((candidate) => candidate.path === segment);
      if (!entry) return undefined;
      if (index === segments.length - 1) return entry.mode;
      if (entry.type !== "tree" || !entry.sha) return undefined;
      treeSha = entry.sha;
    }
    return undefined;
  };

  for (const filePath of paths) {
    if ((await modeOf(filePath)) === "100755") executable.add(filePath);
  }
  return executable;
}

/** The branch is about to be reset: a commit someone else added or amended would be lost. */
async function assertOnlyOurCommit(
  octokit: ReturnType<typeof createOctokit>,
  owner: string,
  repo: string,
  branch: string,
): Promise<void> {
  const { data: ref } = await octokit.rest.git.getRef({
    owner,
    repo,
    ref: `heads/${branch}`,
  });
  const { data: head } = await octokit.rest.git.getCommit({
    owner,
    repo,
    commit_sha: ref.object.sha,
  });
  if (
    head.author.email !== FIX_COMMIT_AUTHOR.email ||
    head.committer.email !== FIX_COMMIT_AUTHOR.email
  ) {
    throw new PublicError(
      `Branch \`${branch}\` has commits that ComplyLoop did not make, so it was left as it is. Merge or delete that branch, then retry.`,
    );
  }
}

/** Each edit is validated against the base commit: a fix from an older revision fails closed. */
export async function commitFixBranch(
  options: FixBranchCommitOptions,
): Promise<FixBranchCommitResult> {
  const { owner, repo } = parseOwnerRepo(options.fullName);
  const octokit = createOctokit(options.accessToken);

  // Fail closed on read-only access: a stored project may predate the connect check or the App may be downgraded.
  let repository: Awaited<ReturnType<typeof octokit.rest.repos.get>>["data"];
  try {
    ({ data: repository } = await octokit.rest.repos.get({ owner, repo }));
  } catch (error) {
    throw new PublicError(
      octokitErrorMessage(
        error,
        `Could not check write access to ${options.fullName}`,
      ),
      "forbidden",
    );
  }
  if (
    repository.permissions?.push !== true &&
    repository.permissions?.admin !== true
  ) {
    throw new PublicError(
      `The GitHub App no longer has write access to ${options.fullName}. Reinstall or update the App installation, then retry.`,
      "forbidden",
    );
  }

  const base = await resolveBaseCommit(
    octokit,
    owner,
    repo,
    options.base,
    options.fullName,
  );
  const { data: baseCommit } = await octokit.rest.git.getCommit({
    owner,
    repo,
    commit_sha: base.sha,
  });

  const editsByPath = new Map<string, FileEdit[]>();
  for (const edit of options.edits) {
    const existing = editsByPath.get(edit.path) ?? [];
    existing.push(edit);
    editsByPath.set(edit.path, existing);
  }

  const changed: Array<{ path: string; sha: string }> = [];

  for (const [filePath, edits] of editsByPath) {
    const current = await readFileText(
      octokit,
      owner,
      repo,
      filePath,
      base.sha,
      options.fullName,
    );
    let next = current;
    for (const edit of edits) next = applyEditToText(next, edit);
    if (next === current) continue;

    const { data: blob } = await octokit.rest.git.createBlob({
      owner,
      repo,
      content: next,
      encoding: "utf-8",
    });
    changed.push({ path: filePath, sha: blob.sha });
  }

  if (changed.length === 0) {
    throw new PublicError(
      "No changes to commit — the verified patch does not change the file content.",
    );
  }

  // The contents API does not expose file modes.
  const executablePaths = await resolveExecutablePaths(
    octokit,
    owner,
    repo,
    baseCommit.tree.sha,
    changed.map((entry) => entry.path),
  );

  const tree = changed.map((entry) => ({
    path: entry.path,
    mode: executablePaths.has(entry.path) ? ("100755" as const) : FIX_FILE_MODE,
    type: "blob" as const,
    sha: entry.sha,
  }));

  const { data: newTree } = await octokit.rest.git.createTree({
    owner,
    repo,
    base_tree: baseCommit.tree.sha,
    tree,
  });
  const { data: commit } = await octokit.rest.git.createCommit({
    owner,
    repo,
    message: options.message,
    tree: newTree.sha,
    parents: [base.sha],
    author: FIX_COMMIT_AUTHOR,
    committer: FIX_COMMIT_AUTHOR,
  });

  try {
    await octokit.rest.git.createRef({
      owner,
      repo,
      ref: `refs/heads/${options.branch}`,
      sha: commit.sha,
    });
  } catch (error) {
    if (octokitErrorStatus(error) !== 422) throw error;
    await assertOnlyOurCommit(octokit, owner, repo, options.branch);
    await octokit.rest.git.updateRef({
      owner,
      repo,
      ref: `heads/${options.branch}`,
      sha: commit.sha,
      force: true,
    });
  }

  return { branch: options.branch, base: base.branch, commitSha: commit.sha };
}

export interface OpenPullRequest {
  url: string;
  base: string;
}

export async function openPullRequestUrl(options: {
  fullName: string;
  accessToken: string;
  head: string;
}): Promise<OpenPullRequest | null> {
  const { owner, repo } = parseOwnerRepo(options.fullName);
  const octokit = createOctokit(options.accessToken);
  try {
    const { data } = await octokit.rest.pulls.list({
      owner,
      repo,
      state: "open",
      head: `${owner}:${options.head}`,
      per_page: 1,
    });
    const pr = data[0];
    if (!pr?.html_url) return null;
    return { url: pr.html_url, base: pr.base.ref };
  } catch {
    return null;
  }
}

export async function createPullRequestViaApi(options: {
  fullName: string;
  accessToken: string;
  head: string;
  base: string;
  title: string;
  body: string;
}): Promise<string> {
  const { owner, repo } = parseOwnerRepo(options.fullName);
  const octokit = createOctokit(options.accessToken);
  try {
    const { data } = await octokit.rest.pulls.create({
      owner,
      repo,
      title: options.title,
      body: options.body,
      head: options.head,
      base: options.base,
      draft: true,
    });
    if (!data.html_url) throw new Error("GitHub PR API returned no html_url.");
    return data.html_url;
  } catch (error) {
    // Retry-safe: reuse the open PR for this head, but only when it targets the same base.
    const existing = await openPullRequestUrl({
      fullName: options.fullName,
      accessToken: options.accessToken,
      head: options.head,
    });
    if (existing?.base === options.base) return existing.url;
    throw new Error(octokitErrorMessage(error, "GitHub PR API failed"));
  }
}
