import "server-only";

import type { EmitterWebhookEvent } from "@octokit/webhooks";
import { verify as verifyWebhookSignature } from "@octokit/webhooks-methods";

import {
  assessmentEnqueueLockKey,
  type DrizzleDb,
  getDrizzle,
  withNamedPostgresAdvisoryLock,
} from "@complyloop/db/postgres";
import {
  type DeliveryProject,
  findProjectsByGithubFullName,
  findProjectsByGithubRepoId,
  recordProjectDefaultBranch,
  recordProjectLastDeployment,
  recordProjectRepositoryIdentity,
} from "@complyloop/db/repo/projects";

import {
  type AssessmentJob,
  enqueueAssessmentJob,
  type EnqueueAssessmentJobInput,
  latestWebhookJobRef,
} from "../assessment/assessment-jobs";
import { isE2EHarnessEnabled } from "../e2e-harness";
import { githubWebhookSecret } from "../env";
import { reportWarning } from "../observability";
import { assertRateLimit } from "../rate-limit";
import { trackedBranchHead } from "./branch-head";
import { createOctokit } from "./github";
import {
  createInstallationAccessToken,
  isGitHubAppConfigured,
} from "./github-app";

type PushPayload = EmitterWebhookEvent<"push">["payload"];
type DeploymentStatusPayload =
  EmitterWebhookEvent<"deployment_status">["payload"];

type WithInstallation = {
  installation?: {
    id: number;
  };
};

function installationIdFromPayload(
  payload: PushPayload | DeploymentStatusPayload,
): number | undefined {
  const withInstallation = payload as WithInstallation;
  return typeof withInstallation.installation?.id === "number"
    ? withInstallation.installation.id
    : undefined;
}

export function isWebhookConfigured(): boolean {
  return Boolean(githubWebhookSecret());
}

export async function verifyGitHubSignature(
  rawBody: string,
  signatureHeader: string | null,
): Promise<boolean> {
  const secret = githubWebhookSecret();
  if (!secret || !signatureHeader) return false;
  try {
    return await verifyWebhookSignature(secret, rawBody, signatureHeader);
  } catch {
    return false;
  }
}

type HandledWebhookEvent =
  | { kind: "push"; payload: PushPayload }
  | { kind: "deployment_status"; payload: DeploymentStatusPayload };

function parseHandledWebhookEvent(
  eventName: string,
  payload: unknown,
): { ok: true; event: HandledWebhookEvent } | { ok: false; message: string } {
  if (typeof payload !== "object" || payload === null) {
    return { ok: false, message: "Invalid payload" };
  }
  if (eventName === "push") {
    return {
      ok: true,
      event: { kind: "push", payload: payload as PushPayload },
    };
  }
  if (eventName === "deployment_status") {
    return {
      ok: true,
      event: {
        kind: "deployment_status",
        payload: payload as DeploymentStatusPayload,
      },
    };
  }
  return { ok: false, message: `Ignored event ${eventName}` };
}

function repositoryFullName(event: HandledWebhookEvent): string | undefined {
  const fullName = event.payload.repository?.full_name;
  return typeof fullName === "string" && fullName.length > 0
    ? fullName
    : undefined;
}

/** Survives renames, unlike `full_name`; older payloads omit it → name fallback. */
function repositoryId(event: HandledWebhookEvent): number | undefined {
  const id = event.payload.repository?.id;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0
    ? id
    : undefined;
}

function repositoryDefaultBranch(
  event: HandledWebhookEvent,
): string | undefined {
  const branch = event.payload.repository?.default_branch;
  return typeof branch === "string" && branch.length > 0 ? branch : undefined;
}

interface RepositoryState {
  fullName: string;
  defaultBranch: string | undefined;
}

/** A redelivered payload carries the name and default branch of its time: ask GitHub for today's. */
async function currentRepositoryState(
  event: HandledWebhookEvent,
  payloadState: RepositoryState,
  repoId: number | undefined,
): Promise<RepositoryState | null> {
  const installationId = installationIdFromPayload(event.payload);
  if (
    repoId === undefined ||
    installationId === undefined ||
    isE2EHarnessEnabled() ||
    !isGitHubAppConfigured()
  ) {
    return payloadState;
  }
  try {
    const octokit = createOctokit(
      await createInstallationAccessToken(installationId),
    );
    const { data } = await octokit.request(
      "GET /repositories/{repository_id}",
      { repository_id: repoId },
    );
    return { fullName: data.full_name, defaultBranch: data.default_branch };
  } catch (error) {
    reportWarning("Could not read the repository from GitHub", {
      code: "webhook_repo_state_failed",
      repoId,
      detail: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

async function persistDefaultBranchIfChanged(
  drizzle: DrizzleDb,
  projectId: string,
  liveBranch: string,
  storedBranch: string | undefined,
): Promise<string | undefined> {
  if (liveBranch === storedBranch) return storedBranch ?? liveBranch;
  // Decide on the post-write row so concurrent renames converge.
  return (
    (await recordProjectDefaultBranch(drizzle, projectId, liveBranch)) ??
    liveBranch
  );
}

const SHA_PATTERN = /^[0-9a-f]{40}$/i;

const ZERO_SHA = "0000000000000000000000000000000000000000";

function checkoutRef(event: HandledWebhookEvent): string | undefined {
  // A branch deletion has no commit to check out; scanning the old tree would resolve findings.
  if (event.kind === "push" && event.payload.deleted === true) return undefined;
  const sha =
    event.kind === "push" ? event.payload.after : event.payload.deployment?.sha;
  if (typeof sha !== "string" || sha === ZERO_SHA) return undefined;
  return SHA_PATTERN.test(sha) ? sha : undefined;
}

/**
 * `ref` varies by host (Vercel sends the SHA). Production counts for the default branch only,
 * previews for others: the first to finish may not be the live site.
 */
function isLiveDeployment(
  payload: DeploymentStatusPayload,
  trackedBranch: string | undefined,
  isDefaultBranch: boolean,
): boolean {
  if (payload.deployment_status?.state !== "success") return false;
  const { ref, sha, environment } = payload.deployment ?? {};
  if (/^production/i.test(environment ?? "") !== isDefaultBranch) return false;
  const onTrackedBranch =
    trackedBranch !== undefined &&
    (ref === trackedBranch || ref === `refs/heads/${trackedBranch}`);
  const refIsCommit =
    typeof ref === "string" &&
    typeof sha === "string" &&
    ref.toLowerCase() === sha.toLowerCase();
  return onTrackedBranch || refIsCommit;
}

function isTrackedBranchPush(
  payload: PushPayload,
  trackedBranch: string | undefined,
): boolean {
  return (
    typeof payload.ref === "string" &&
    typeof trackedBranch === "string" &&
    payload.ref === `refs/heads/${trackedBranch}`
  );
}

export interface WebhookHandleResult {
  handled: boolean;
  message: string;
  jobIds?: string[];
  /** Projects that got no job although the delivery reached them. */
  errors?: { projectId: string; error: unknown }[];
}

type WebhookProject = DeliveryProject;

/**
 * A row bound to another id is a different repo that once had this name. Name matches count only
 * for legacy rows without an id, merged with id matches.
 */
function deliveryCandidates(
  byId: readonly WebhookProject[],
  byName: readonly WebhookProject[],
  repoId: number | undefined,
): WebhookProject[] {
  if (repoId === undefined) return [...byName];
  const seen = new Set(byId.map((project) => project.id));
  const legacy = byName.filter(
    (project) => project.repoId === undefined && !seen.has(project.id),
  );
  return [...byId, ...legacy].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
}

/**
 * Pinned deliveries go to every project bound to that installation; an installation-less one
 * only to a single unbound project.
 */
function deliveryProjects(
  candidates: readonly WebhookProject[],
  payloadInstallationId: number | undefined,
  fullName: string,
): { ok: true; projects: WebhookProject[] } | { ok: false; message: string } {
  if (payloadInstallationId !== undefined) {
    const pinned = candidates.filter(
      (candidate) => candidate.installationId === payloadInstallationId,
    );
    return pinned.length > 0
      ? { ok: true, projects: pinned }
      : { ok: false, message: `Installation id mismatch for ${fullName}.` };
  }
  if (candidates.length > 1) {
    return {
      ok: false,
      message: `Ambiguous project for ${fullName}: connected in ${candidates.length} organizations without a delivery installation id.`,
    };
  }
  const [only] = candidates;
  if (!only || only.installationId !== undefined) {
    return { ok: false, message: `Installation id mismatch for ${fullName}.` };
  }
  return { ok: true, projects: [only] };
}

async function handleProjectDelivery(
  drizzle: DrizzleDb,
  event: HandledWebhookEvent,
  project: WebhookProject,
  fullName: string,
  currentDefaultBranch: string | undefined,
  deliveryId: string | undefined,
): Promise<{ message: string; jobId?: string }> {
  let liveDefaultBranch = currentDefaultBranch ?? project.defaultBranch;
  if (currentDefaultBranch) {
    const freshBranch = await persistDefaultBranchIfChanged(
      drizzle,
      project.id,
      currentDefaultBranch,
      project.defaultBranch,
    );
    if (freshBranch) liveDefaultBranch = freshBranch;
  }

  const trackedBranch = project.trackedBranch ?? liveDefaultBranch;

  if (
    event.kind === "push" &&
    !isTrackedBranchPush(event.payload, trackedBranch)
  ) {
    // Scanning other branches could resolve findings off the project's real state.
    return {
      message: `Ignored push to a branch other than the tracked branch (${trackedBranch ?? "unknown"}) for ${fullName}.`,
    };
  }

  await assertRateLimit(`webhook:${project.id}`, 60, 60_000);
  const ref = checkoutRef(event);
  if (!ref) {
    return {
      message: `Ignored ${event.kind} without a valid checkout SHA for ${fullName}.`,
    };
  }

  let deployedSha: string | undefined;
  if (event.kind === "deployment_status") {
    const isDefaultBranch = trackedBranch === liveDefaultBranch;
    if (!isLiveDeployment(event.payload, trackedBranch, isDefaultBranch)) {
      return {
        message: `Ignored deployment status for ${fullName}: not a successful live deployment of the tracked branch.`,
      };
    }
    deployedSha = ref;
  }

  const input: EnqueueAssessmentJobInput = {
    projectId: project.id,
    trigger: "webhook",
    // Per project: one delivery may fan out, and the key is globally unique.
    idempotencyKey: deliveryId ? `${deliveryId}:${project.id}` : undefined,
    payload: {
      ref,
      eventName: event.kind,
      ...(deployedSha ? { deployedSha } : {}),
    },
  };
  const job = deployedSha
    ? await enqueueLatestDeployment(
        drizzle,
        input,
        deployedSha,
        // No push was ever received (new project, or old jobs deleted): ask GitHub.
        (await latestWebhookJobRef(project.id)) === null
          ? await trackedBranchHead({ ...project, trackedBranch })
          : null,
      )
    : await enqueueAssessmentJob(input);
  if (!job) {
    return {
      message: `Ignored deployment of ${ref.slice(0, 7)} for ${fullName}: it is not the latest pushed commit.`,
    };
  }
  if (deployedSha) {
    await recordProjectLastDeployment(drizzle, project.id, deployedSha);
  }
  return { message: `Queued re-assessment of ${fullName}.`, jobId: job.id };
}

/**
 * The push webhook precedes its deployment, so a deployment of any other commit was replaced.
 * Compared under the enqueue lock: a push landing in between would be overtaken by this older commit.
 */
function enqueueLatestDeployment(
  drizzle: DrizzleDb,
  input: EnqueueAssessmentJobInput,
  ref: string,
  branchHead: string | null,
): Promise<AssessmentJob | null> {
  return withNamedPostgresAdvisoryLock(
    drizzle,
    assessmentEnqueueLockKey(input.projectId),
    async (tx) =>
      ((await latestWebhookJobRef(input.projectId, tx)) ?? branchHead) === ref
        ? enqueueAssessmentJob(input, tx)
        : null,
  );
}

/** Never clones or scans in the request: it resolves projects and creates idempotent jobs. */
export async function handleGitHubWebhookEvent(
  eventName: string,
  payload: unknown,
  deliveryId?: string,
): Promise<WebhookHandleResult> {
  const parsed = parseHandledWebhookEvent(eventName, payload);
  if (!parsed.ok) return { handled: false, message: parsed.message };

  const fullName = repositoryFullName(parsed.event);
  if (!fullName) return { handled: false, message: "No repository in payload" };

  const drizzle = await getDrizzle();
  const repoId = repositoryId(parsed.event);
  const [byId, byName] = await Promise.all([
    repoId !== undefined
      ? findProjectsByGithubRepoId(drizzle, repoId)
      : Promise.resolve([]),
    findProjectsByGithubFullName(drizzle, fullName),
  ]);
  const candidates = deliveryCandidates(byId, byName, repoId);
  if (candidates.length === 0) {
    return { handled: false, message: `No connected project for ${fullName}` };
  }
  const routed = deliveryProjects(
    candidates,
    installationIdFromPayload(parsed.event.payload),
    fullName,
  );
  if (!routed.ok) return { handled: false, message: routed.message };

  const payloadState: RepositoryState = {
    fullName,
    defaultBranch: repositoryDefaultBranch(parsed.event),
  };
  const identityDiffers = (project: WebhookProject, name: string) =>
    repoId !== undefined &&
    (project.repoId !== repoId ||
      (project.fullName ?? "").toLowerCase() !== name.toLowerCase());
  const differs = routed.projects.some(
    (project) =>
      identityDiffers(project, fullName) ||
      (payloadState.defaultBranch !== undefined &&
        payloadState.defaultBranch !== project.defaultBranch),
  );
  const current = differs
    ? await currentRepositoryState(parsed.event, payloadState, repoId)
    : payloadState;

  if (repoId !== undefined && current) {
    // Self-heal renames and backfill legacy ids. Delivery-owned: no project lock.
    for (const project of routed.projects) {
      if (identityDiffers(project, current.fullName)) {
        try {
          await recordProjectRepositoryIdentity(drizzle, project.id, {
            repoId,
            fullName: current.fullName,
          });
        } catch (error) {
          // Best effort: a name collision in the same org must not fail the delivery and lose the scan.
          reportWarning("Could not record the repository identity", {
            code: "webhook_repo_identity_failed",
            projectId: project.id,
            repoId,
            detail: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  const outcomes: { message: string; jobId?: string }[] = [];
  const errors: { projectId: string; error: unknown }[] = [];
  for (const project of routed.projects) {
    try {
      outcomes.push(
        await handleProjectDelivery(
          drizzle,
          parsed.event,
          project,
          fullName,
          current?.defaultBranch,
          deliveryId,
        ),
      );
    } catch (error) {
      errors.push({ projectId: project.id, error });
    }
  }
  const jobIds = outcomes.flatMap((outcome) =>
    outcome.jobId ? [outcome.jobId] : [],
  );
  return {
    handled: jobIds.length > 0,
    message: [...new Set(outcomes.map((outcome) => outcome.message))].join(" "),
    ...(jobIds.length > 0 ? { jobIds } : {}),
    ...(errors.length > 0 ? { errors } : {}),
  };
}
