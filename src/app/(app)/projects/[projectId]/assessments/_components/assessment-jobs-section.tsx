import {
  publicAssessmentJobView,
  recentAssessmentJobsForProject,
} from "@/server/assessment/assessment-jobs";

import { AssessmentJobStatusLive } from "./assessment-job-status-live";

export async function AssessmentJobsSection({
  projectId,
  canRetry,
  canCancel,
}: {
  projectId: string;
  canRetry: boolean;
  canCancel: boolean;
}) {
  const jobs = (await recentAssessmentJobsForProject(projectId))
    .filter(
      (job) =>
        job.status === "queued" ||
        job.status === "running" ||
        job.status === "failed",
    )
    .map(publicAssessmentJobView);
  if (jobs.length === 0) return null;
  return (
    <AssessmentJobStatusLive
      key={jobs.map((job) => `${job.id}:${job.status}`).join("|")}
      projectId={projectId}
      initialJobs={jobs}
      canRetry={canRetry}
      canCancel={canCancel}
    />
  );
}
