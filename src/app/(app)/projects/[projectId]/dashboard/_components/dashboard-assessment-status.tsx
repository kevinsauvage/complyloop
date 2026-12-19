import {
  publicAssessmentJobView,
  recentAssessmentJobsForProject,
} from "@/server/assessment/assessment-jobs";

import { DashboardAssessmentLine } from "./dashboard-assessment-line";

export async function DashboardAssessmentStatus({
  projectId,
}: {
  projectId: string;
}) {
  const jobs = (await recentAssessmentJobsForProject(projectId)).map(
    publicAssessmentJobView,
  );
  return (
    <DashboardAssessmentLine
      key={jobs.map((job) => `${job.id}:${job.status}`).join("|")}
      projectId={projectId}
      initialJobs={jobs}
    />
  );
}
