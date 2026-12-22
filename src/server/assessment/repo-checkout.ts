import "server-only";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import git, { type HttpClient } from "isomorphic-git";
import http from "isomorphic-git/http/node";

import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { isE2EHarnessEnabled } from "../e2e-harness";
import { gitBasicAuthHeader, type GitHttpAuth } from "../github/git-http";
import {
  githubPublicCloneUrl,
  parseOwnerRepo,
  redactCloneUrl,
} from "../github/github";
import { requireProjectRepoAccess } from "../github/github-connector";
import { refForProjectCheckout } from "../github/tracked-branch";
import { withFixtureCheckout } from "./fixture-checkout";

export interface RepoCheckoutOptions {
  fullName: string;
  accessToken: string;
  ref?: string;
  signal?: AbortSignal;
}

/** Only hex SHAs and strict branch/tag names reach git. Short SHAs cannot be fetched by hash. */
export function parseCheckoutRef(ref: string): string {
  if (
    ref.length === 0 ||
    ref.length > 128 ||
    /[\x00-\x20\x7f\s]/.test(ref) ||
    ref.startsWith("-") ||
    ref.startsWith("/") ||
    ref.startsWith(".")
  ) {
    throw new PublicError("Invalid checkout ref.", "ref_not_found");
  }
  if (/^[0-9a-f]{4,64}$/i.test(ref)) return ref;
  if (
    /^[A-Za-z0-9._/-]+$/.test(ref) &&
    !ref.includes("..") &&
    !ref.includes("@{") &&
    !ref.endsWith("/") &&
    !ref.endsWith(".") &&
    !ref.endsWith(".lock")
  ) {
    return ref;
  }
  throw new PublicError("Invalid checkout ref.", "ref_not_found");
}

const TRANSFER_TIMEOUT_MS = 120_000;
const FULL_SHA = /^[0-9a-f]{40}$/i;

function refNotFound(ref: string): PublicError {
  return new PublicError(
    `Ref not found: ${ref}. The branch or commit may have been deleted.`,
    "ref_not_found",
  );
}

function isRefNotFoundError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  // A fetch of an unknown commit succeeds; only its checkout reports it missing.
  if (code === "NotFoundError" || code === "CommitNotFetchedError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /Could not find|not our ref/i.test(message);
}

/** A commit is fetched alone and a branch is cloned alone: the default branch is never downloaded first. */
async function shallowCheckout(
  rootPath: string,
  url: string,
  auth: GitHttpAuth,
  ref: string | undefined,
  cancel: AbortSignal | undefined,
): Promise<void> {
  cancel?.throwIfAborted();
  // The abort stops the download; the race is still needed because isomorphic-git's node stream
  // adapter drops a socket error that arrives while no read is pending, which would hang the transfer.
  const controller = new AbortController();
  const deadline = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () =>
      reject(new Error("aborted")),
    );
  });
  const abort = () => controller.abort();
  const timer = setTimeout(abort, TRANSFER_TIMEOUT_MS);
  cancel?.addEventListener("abort", abort, { once: true });
  const client: HttpClient = {
    request: (request) =>
      http.request({ ...request, signal: controller.signal }),
  };
  const transfer = {
    fs,
    http: client,
    dir: rootPath,
    url,
    depth: 1,
    singleBranch: true,
    headers: auth.headers,
  };
  const run = (async () => {
    if (ref && FULL_SHA.test(ref)) {
      const sha = ref.toLowerCase();
      await git.init({ fs, dir: rootPath });
      await git.fetch({ ...transfer, ref: sha, tags: false });
      await git.checkout({ fs, dir: rootPath, ref: sha });
    } else {
      await git.clone({ ...transfer, ref, noTags: true });
    }
  })();
  run.catch(() => {});
  try {
    await Promise.race([run, deadline]);
  } catch (error) {
    if (controller.signal.aborted) {
      // An abandoned transfer can recreate the directory after the caller removed it.
      run
        .catch(() => {})
        .then(() => fs.promises.rm(rootPath, { recursive: true, force: true }))
        .catch(() => {});
      cancel?.throwIfAborted();
      throw new PublicError(
        "git clone timed out — the repository may be unreachable or too large.",
        "connect",
      );
    }
    if (ref && isRefNotFoundError(error)) throw refNotFound(ref);
    const detail = error instanceof Error ? error.message : "unknown error";
    throw new PublicError(
      `git clone failed: ${redactCloneUrl(detail).trim().slice(0, 400)}`,
      "connect",
    );
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener("abort", abort);
  }
}

/** Worker-only: request handlers read single files through the contents API. The token travels in a header. */
export async function withRepoCheckout<T>(
  options: RepoCheckoutOptions,
  fn: (rootPath: string) => Promise<T>,
): Promise<T> {
  if (isE2EHarnessEnabled()) {
    return withFixtureCheckout(fn);
  }

  const ref =
    options.ref === undefined ? undefined : parseCheckoutRef(options.ref);
  const { fullName, accessToken } = options;
  parseOwnerRepo(fullName);
  // Start marker so a stall inside clone/fetch is visible in function logs.
  console.info(
    `[progress] checkout started repo=${fullName} ref=${ref ?? "default"}`,
  );
  const rootPath = fs.mkdtempSync(
    path.join(os.tmpdir(), "complyloop-checkout-"),
  );
  try {
    await shallowCheckout(
      rootPath,
      githubPublicCloneUrl(fullName),
      gitBasicAuthHeader(accessToken),
      ref,
      options.signal,
    );
    // The quota check is the scan's own walk.
    return await fn(rootPath);
  } finally {
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}

export async function withProjectCheckout<T>(
  project: Project,
  fn: (rootPath: string) => Promise<T>,
  ref?: string,
  signal?: AbortSignal,
): Promise<T> {
  if (isE2EHarnessEnabled()) {
    return withFixtureCheckout(fn);
  }

  const { fullName, accessToken } = await requireProjectRepoAccess(project);
  return withRepoCheckout(
    {
      fullName,
      accessToken,
      ref: refForProjectCheckout(project, ref),
      signal,
    },
    fn,
  );
}
