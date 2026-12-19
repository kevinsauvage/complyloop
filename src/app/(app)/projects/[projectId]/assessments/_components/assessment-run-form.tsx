import { StatefulActionForm } from "@/components/forms/stateful-action-form";
import { runAssessmentAction } from "@/server/actions/assessment";
import { activeAssessmentJobForProject } from "@/server/assessment/assessment-jobs";

/**
 * Disabled only while a scan is live: a queued job leaves it enabled, because
 * clicking again re-kicks a worker whose dispatch failed.
 */
async function loadActiveJob(projectId: string) {
  const activeJob = await activeAssessmentJobForProject(projectId);
  // Plain helper (not a component): `Date.now()` here keeps the component
  // body pure for `react-hooks/purity`.
  const now = Date.now();
  const leaseExpiresAt = activeJob?.leaseExpiresAt;
  const runningLive =
    activeJob?.status === "running" &&
    leaseExpiresAt !== undefined &&
    Number.isFinite(Date.parse(leaseExpiresAt)) &&
    Date.parse(leaseExpiresAt) > now;
  return { activeJob, runningLive };
}

export async function AssessmentRunForm({ projectId }: { projectId: string }) {
  const { runningLive } = await loadActiveJob(projectId);
  return (
    <StatefulActionForm
      action={runAssessmentAction}
      submitLabel="Run assessment"
      pendingLabel="Queuing…"
      variant="default"
      size="sm"
      disabled={runningLive}
      refreshOnSuccess
      toastOnlySuccess
    >
      <input type="hidden" name="projectId" value={projectId} />
    </StatefulActionForm>
  );
}
