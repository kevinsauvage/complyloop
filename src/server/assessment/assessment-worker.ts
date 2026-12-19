import "server-only";

import type { AssessmentJobStage } from "@/core/assessment/assessment-jobs";

import { reportError, reportEvent, reportWarning } from "../observability";
import { loadProjectDb } from "../workspace/db";
import {
  ASSESSMENT_JOB_HEARTBEAT_MS,
  claimNextAssessmentJob,
  completeAssessmentJob,
  failAssessmentJob,
  refreshAssessmentJobLease,
  updateAssessmentJobStage,
} from "./assessment-job-lease";
import { createJobProgress } from "./assessment-job-progress";
import {
  type AssessmentJob,
  AssessmentJobCancelledError,
} from "./assessment-jobs";
import {
  applyAuthoritativeAssessment,
  recordAssessmentFailureEvidence,
  toPipelineInput,
} from "./assessment-pipeline";
import { scanAssessment } from "./assessment-scan";
import { withProjectCheckout } from "./repo-checkout";

/**
 * Only a manual run, a default-branch push or a default-branch deployment may
 * derive persistent state. Anything else is non-authoritative: fail closed.
 */
export function resolveJobAuthoritative(job: AssessmentJob): boolean {
  if (job.trigger === "manual") return true;
  if (job.trigger !== "webhook") return false;
  return (
    job.payload.eventName === "push" ||
    job.payload.eventName === "deployment_status"
  );
}

/**
 * Alerts come from webhook runs — except when deployments are reported: a push
 * run is untied there, and the commit-tied run of the same push alerts instead.
 */
export function shouldCollectAlerts(
  job: AssessmentJob,
  project: { lastDeployment?: unknown },
  scan: { runtime: { tied: boolean } },
): boolean {
  if (job.trigger !== "webhook") return false;
  const deferToDeployment =
    job.payload.eventName === "push" &&
    project.lastDeployment !== undefined &&
    !scan.runtime.tied;
  return !deferToDeployment;
}

async function runClaimedAssessmentJob(
  job: AssessmentJob,
  onLeaseRenewed?: (leaseExpiresAt: string) => void,
): Promise<{ cancelled: boolean }> {
  const db = await loadProjectDb(job.projectId);
  const pipelineInput = toPipelineInput(db, job.projectId);
  const { project } = pipelineInput;

  const authoritative = resolveJobAuthoritative(job);

  // Heartbeat: a long scan must not expire mid-run. Seeing the job leave
  // `running` means the user cancelled → skip complete/fail/evidence.
  let expectedLease = job.leaseExpiresAt;
  let cancelledRemotely = false;
  let renewInFlight = false;
  const heartbeat =
    expectedLease && job.startedAt
      ? setInterval(() => {
          // Overlapping renews carry a stale lease, read as a remote cancel.
          if (renewInFlight) return;
          renewInFlight = true;
          void (async () => {
            try {
              const renewed = await refreshAssessmentJobLease({
                id: job.id,
                attempts: job.attempts,
                leaseExpiresAt: expectedLease as string,
                startedAt: job.startedAt as string,
              });
              if (renewed) {
                expectedLease = renewed;
                onLeaseRenewed?.(renewed);
              } else {
                cancelledRemotely = true;
                clearInterval(heartbeat ?? undefined);
              }
            } catch (error) {
              reportWarning("Assessment job heartbeat failed", {
                code: "assessment_job_heartbeat_failed",
                jobId: job.id,
                error: error instanceof Error ? error.message : String(error),
              });
            } finally {
              renewInFlight = false;
            }
          })();
        }, ASSESSMENT_JOB_HEARTBEAT_MS)
      : null;
  if (heartbeat && typeof heartbeat.unref === "function") heartbeat.unref();

  const progress = createJobProgress(job);

  try {
    const reportStage = (stage: AssessmentJobStage): void => {
      void updateAssessmentJobStage(job.id, stage);
      progress.emit({ kind: "stage", detail: { stage } });
    };
    const checkoutStart = Date.now();
    let checkoutMs = 0;
    let scanMs = 0;
    let applyMs = 0;
    let applyCancelled = false;
    reportStage("checkout");
    const result = await withProjectCheckout(
      project,
      async (rootPath) => {
        checkoutMs = Date.now() - checkoutStart;
        const scanStart = Date.now();
        const scan = await scanAssessment(pipelineInput, {
          rootPath,
          authoritative,
          deployedSha: job.payload.deployedSha,
          onStage: reportStage,
          onRuntimeProgress: (event) => {
            if (event.kind === "site") {
              progress.emit({ kind: "site", detail: {} });
              return;
            }
            const { kind, ...detail } = event;
            progress.emit({ kind, detail });
          },
        });
        scanMs = Date.now() - scanStart;
        const trigger = job.payload.eventName ?? "manual assessment";

        if (authoritative && !cancelledRemotely) {
          const applyStart = Date.now();
          reportStage("apply");
          try {
            await applyAuthoritativeAssessment({
              project,
              job,
              scan,
              rootPath,
              collectAlerts: shouldCollectAlerts(job, project, scan),
              trigger,
            });
            progress.emit({
              kind: "done",
              detail: { assessmentId: scan.assessmentId },
            });
          } catch (error) {
            if (!(error instanceof AssessmentJobCancelledError)) throw error;
            applyCancelled = true;
            return null;
          } finally {
            applyMs = Date.now() - applyStart;
          }
        }

        return true as const;
      },
      job.payload.ref,
    );
    if (result === null || applyCancelled) {
      return { cancelled: true };
    }
    const totalMs = Date.now() - checkoutStart;
    reportEvent("assessment stage timings", {
      code: "assessment_stage_timing",
      projectId: project.id,
      jobId: job.id,
      checkoutMs,
      scanMs,
      applyMs,
      totalMs,
    });

    return { cancelled: cancelledRemotely };
  } finally {
    // Before the job is settled, so a finished run already has its whole log.
    await progress.flush();
    if (heartbeat) clearInterval(heartbeat);
  }
}

export type AssessmentWorkerResult =
  | { kind: "idle" }
  | { kind: "succeeded"; jobId: string }
  | { kind: "retrying"; jobId: string }
  | { kind: "failed"; jobId: string }
  | { kind: "cancelled"; jobId: string };

export type RunningAssessmentJobResult = Exclude<
  AssessmentWorkerResult,
  { kind: "idle" }
>;

/**
 * Re-audits one implemented remediation and applies the verdict. Short enough
 * to skip the heartbeat; dynamically imported to keep the static graph clean.
 */
async function settleRunningVerifyJob(
  job: AssessmentJob,
): Promise<RunningAssessmentJobResult> {
  const findingId = job.payload.findingId;
  reportEvent("remediation verify job claimed", {
    code: "remediation_verify_job_claimed",
    jobId: job.id,
    projectId: job.projectId,
    findingId,
    attempts: job.attempts,
  });
  if (!findingId) {
    await failAssessmentJob(job, new Error("Verify job missing findingId."));
    return { kind: "failed", jobId: job.id };
  }
  try {
    const { runRemediationVerifyJob } =
      await import("./remediation-verify-worker");
    await runRemediationVerifyJob(findingId);
    await completeAssessmentJob(job);
    reportEvent("remediation verify job completed", {
      code: "remediation_verify_job_succeeded",
      jobId: job.id,
      projectId: job.projectId,
      findingId,
    });
    return { kind: "succeeded", jobId: job.id };
  } catch (error) {
    const status = await failAssessmentJob(job, error);
    reportError(error, {
      code:
        status === "failed"
          ? "remediation_verify_job_failed"
          : "remediation_verify_job_retrying",
      jobId: job.id,
      projectId: job.projectId,
      findingId,
      attempts: job.attempts,
    });
    return { kind: status === "failed" ? "failed" : "retrying", jobId: job.id };
  }
}

async function settleRunningReviewJob(
  job: AssessmentJob,
): Promise<RunningAssessmentJobResult> {
  const reviewId = job.payload.reviewId;
  if (!reviewId) {
    await failAssessmentJob(job, new Error("Review job missing reviewId."));
    return { kind: "failed", jobId: job.id };
  }
  try {
    const { runRequirementReviewJob } =
      await import("./requirement-review-worker");
    await runRequirementReviewJob(reviewId);
    await completeAssessmentJob(job);
    return { kind: "succeeded", jobId: job.id };
  } catch (error) {
    const status = await failAssessmentJob(job, error);
    if (status === "failed") {
      const { failQueuedReview } = await import("./requirement-review-worker");
      await failQueuedReview(reviewId);
    }
    reportError(error, {
      code:
        status === "failed"
          ? "requirement_review_job_failed"
          : "requirement_review_job_retrying",
      jobId: job.id,
      projectId: job.projectId,
      reviewId,
      attempts: job.attempts,
    });
    return { kind: status === "failed" ? "failed" : "retrying", jobId: job.id };
  }
}

/** Runs an already-`running` job to a terminal state. */
export async function settleRunningAssessmentJob(
  job: AssessmentJob,
): Promise<RunningAssessmentJobResult> {
  if (job.trigger === "verify_remediation") {
    return settleRunningVerifyJob(job);
  }
  if (job.trigger === "review_requirement") {
    return settleRunningReviewJob(job);
  }
  reportEvent("assessment job claimed", {
    code: "assessment_job_claimed",
    jobId: job.id,
    projectId: job.projectId,
    trigger: job.trigger,
    attempts: job.attempts,
  });
  // Complete/fail match on (startedAt, leaseExpiresAt): it must be the renewed
  // lease, or any scan longer than a heartbeat no-ops and gets re-run.
  let effectiveJob = job;
  try {
    const outcome = await runClaimedAssessmentJob(job, (leaseExpiresAt) => {
      effectiveJob = { ...job, leaseExpiresAt };
    });
    if (outcome.cancelled) {
      reportEvent("assessment job cancelled", {
        code: "assessment_job_cancelled",
        jobId: job.id,
        projectId: job.projectId,
      });
      return { kind: "cancelled", jobId: job.id };
    }
    await completeAssessmentJob(effectiveJob);
    reportEvent("assessment job completed", {
      code: "assessment_job_succeeded",
      jobId: job.id,
      projectId: job.projectId,
    });
    return { kind: "succeeded", jobId: job.id };
  } catch (error) {
    const status = await failAssessmentJob(effectiveJob, error);
    await recordAssessmentFailureEvidence({
      projectId: effectiveJob.projectId,
      job: effectiveJob,
      error,
      phase: status === "failed" ? "failed" : "retrying",
    });
    reportError(error, {
      code:
        status === "failed"
          ? "assessment_job_failed"
          : "assessment_job_retrying",
      jobId: job.id,
      projectId: job.projectId,
      attempts: job.attempts,
    });
    return { kind: status === "failed" ? "failed" : "retrying", jobId: job.id };
  }
}

export async function processNextAssessmentJob(): Promise<AssessmentWorkerResult> {
  const job = await claimNextAssessmentJob();
  if (!job) {
    return { kind: "idle" };
  }
  return settleRunningAssessmentJob(job);
}

/** Drain-script teardown: release the browser and DB pool so Node can exit. */
export async function closeAssessmentWorker(): Promise<void> {
  try {
    const { closeRuntimeBrowser } =
      await import("@complyloop/analysis-core/runtime/browser");
    await closeRuntimeBrowser();
  } catch (error) {
    reportWarning("Assessment worker browser close failed.", {
      code: "assessment_worker_teardown_failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    const { closeDrizzle } = await import("@complyloop/db/postgres");
    await closeDrizzle();
  } catch (error) {
    reportWarning("Assessment worker DB close failed.", {
      code: "assessment_worker_teardown_failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
