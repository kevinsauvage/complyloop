import "server-only";

import type { Alert } from "@complyloop/analysis-core/contract/entities";
import type {
  Control,
  Project,
} from "@complyloop/analysis-core/contract/project-types";
import {
  acquireNamedPostgresAdvisoryLock,
  getDrizzle,
  projectWriteLockKey,
} from "@complyloop/db/postgres";
import { listAlertsForProject } from "@complyloop/db/repo/alerts";
import {
  applyAssessmentPayload,
  type ProjectSlice,
} from "@complyloop/db/repo/apply";
import {
  findSupersedingAssessmentJob,
  getAssessmentJobStatus,
} from "@complyloop/db/repo/assessment-jobs";
import { insertEvidence } from "@complyloop/db/repo/evidence";
import { loadProjectRuntime } from "@complyloop/db/workspace-load";

import type { AssessmentJobStage } from "@/core/assessment/assessment-jobs";

import { reportWarning } from "../observability";
import { loadProjectDb, withProjectLockForWorker } from "../workspace/db";
import { type AssessmentRunResult, reconcileAssessment } from "./assessment";
import { storedJobError } from "./assessment-job-lease";
import {
  type AssessmentJob,
  AssessmentJobCancelledError,
} from "./assessment-jobs";
import type { AssessmentScanResult } from "./assessment-scan";
export { toPipelineInput } from "./assessment-scratch";

/** `superseded`: a newer commit was already applied while this job waited for its retry. */
export type ApplyOutcome = "applied" | "superseded";

/**
 * Reconciles against rows loaded under the lock, not the pre-scan slice, so mid-scan user edits
 * stay consistent with the audit trail.
 */
export async function applyAuthoritativeAssessment(input: {
  project: Project;
  job: AssessmentJob;
  scan: AssessmentScanResult;
  rootPath: string;
  collectAlerts: boolean;
  trigger: string;
  controls?: readonly Control[];
  onStage?: (stage: AssessmentJobStage) => void;
}): Promise<ApplyOutcome> {
  const { project, job, scan, rootPath, collectAlerts, trigger } = input;
  const drizzle = await getDrizzle();
  return drizzle.transaction(async (tx) => {
    await acquireNamedPostgresAdvisoryLock(tx, projectWriteLockKey(project.id));
    // Re-check the job inside the transaction: a cancel after the worker's pre-apply check must discard the run.
    if (
      (await getAssessmentJobStatus(tx, job.id, job.attempts)) !== "running"
    ) {
      throw new AssessmentJobCancelledError(job.id);
    }

    const newerJobId = await findSupersedingAssessmentJob(
      tx,
      project.id,
      job.id,
    );
    if (newerJobId) {
      await insertEvidence(tx, {
        kind: "assessment_job",
        summary: `Assessment job ${job.id} was not applied: a newer commit of "${project.name}" is already assessed.`,
        projectId: project.id,
        detail: {
          phase: "superseded",
          jobId: job.id,
          trigger: job.trigger,
          supersededBy: newerJobId,
        },
      });
      return "superseded";
    }

    // `reconcileAssessment` clones its input, so `baseline` stays the pre-reconcile slice for the no-op diff.
    const fresh = await loadProjectRuntime(tx, project.id);
    const baseline: ProjectSlice = {
      findings: fresh.findings,
      remediations: fresh.remediations,
      requirements: fresh.requirements,
      alerts: fresh.alerts,
    };
    const run = await reconcileAssessment(
      {
        project,
        findings: fresh.findings,
        remediations: fresh.remediations,
        requirements: fresh.requirements,
        assessments: fresh.assessments,
      },
      scan,
      {
        rootPath,
        authoritative: true,
        controls: input.controls,
        onStage: input.onStage,
      },
    );
    // From a read under the lock: a pre-scan slice could refresh a just-read alert or duplicate a new one.
    const alerts = collectAlerts
      ? buildRegressionAlerts({
          alerts: await listAlertsForProject(tx, project.id),
          run,
          projectId: project.id,
          trigger,
        })
      : [];
    await applyAssessmentPayload(
      tx,
      {
        assessment: run.assessment,
        evidence: run.evidence,
        findings: run.findings,
        remediations: run.remediations,
        requirements: run.requirements,
        alerts,
      },
      { baseline },
    );
    await insertEvidence(tx, {
      kind: "assessment_job",
      summary: `Assessment job ${job.id} completed for "${project.name}"`,
      projectId: project.id,
      assessmentId: run.assessment.id,
      detail: {
        phase: "completed",
        jobId: job.id,
        trigger: job.trigger,
        alerts: alerts.length,
        // Answers "was commit X assessed?" for coalesced pushes.
        ...(job.payload.supersededRefs?.length
          ? { supersededRefs: job.payload.supersededRefs }
          : {}),
      },
    });
    return "applied";
  });
}

function buildRegressionAlerts(input: {
  alerts: ReadonlyArray<Alert>;
  run: AssessmentRunResult;
  projectId: string;
  trigger: string;
}): Alert[] {
  const { alerts: projectAlerts, run, projectId, trigger } = input;
  const assessment = run.assessment;
  const primaryChange = assessment.changesSincePrevious?.[0];

  return run.evidence
    .filter(
      (record) =>
        record.assessmentId === assessment.id &&
        record.kind === "requirement_status_changed" &&
        record.detail?.regression === true,
    )
    .map((record) => {
      const openFinding = record.controlId
        ? run.findings.find(
            (finding) =>
              finding.controlId === record.controlId &&
              finding.status === "open",
          )
        : undefined;
      // An unread alert for the same control is refreshed in place; once read, a recurrence mints a new one.
      const existingUnread = record.controlId
        ? projectAlerts.find(
            (alert) =>
              alert.projectId === projectId &&
              alert.kind === "compliance_regression" &&
              !alert.read &&
              alert.detail?.controlId === record.controlId,
          )
        : undefined;

      return {
        id: existingUnread?.id ?? crypto.randomUUID(),
        projectId,
        kind: "compliance_regression" as const,
        summary: `${record.summary} (triggered by ${trigger})`,
        at: new Date().toISOString(),
        read: false,
        assessmentId: assessment.id,
        detail: {
          ...record.detail,
          trigger,
          controlId: record.controlId,
          findingId: openFinding?.id,
          commitSha: assessment.sources?.gitHead,
          changeFilePath: primaryChange?.filePath,
        },
      };
    });
}

/** Under the project lock so it serializes with applies. Never masks the original job failure. */
export async function recordAssessmentFailureEvidence(input: {
  projectId: string;
  job: AssessmentJob;
  error: unknown;
  phase: "failed" | "retrying";
}): Promise<void> {
  const { projectId, job, error, phase } = input;
  try {
    const db = await loadProjectDb(projectId);
    const project = db.projects.find((candidate) => candidate.id === projectId);
    if (!project) return;
    const errorMessage =
      error instanceof Error ? error.message : "Assessment job failed.";
    await withProjectLockForWorker(projectId, async (tx) => {
      await insertEvidence(tx, {
        kind: "assessment_job",
        summary:
          phase === "failed"
            ? `Assessment job ${job.id} failed after ${job.attempts} attempt(s).`
            : `Assessment job ${job.id} failed attempt ${job.attempts}; retrying.`,
        projectId: project.id,
        detail: {
          phase,
          jobId: job.id,
          attempts: job.attempts,
          error: storedJobError(errorMessage),
        },
      });
    });
  } catch (evidenceError) {
    reportWarning(
      evidenceError instanceof Error
        ? evidenceError.message
        : "Could not record assessment failure evidence.",
      { code: "assessment_job_failure_evidence_failed", jobId: job.id },
    );
  }
}
