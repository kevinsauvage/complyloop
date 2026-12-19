import "server-only";

import { getDrizzle } from "@complyloop/db/postgres";
import { jobIdsByAssessment } from "@complyloop/db/repo/assessment-job-events";
import { listAssessmentHistoryForProject } from "@complyloop/db/repo/assessments";

import { loadProjectPage } from "@/server/workspace/project-page";

const HISTORY_LIMIT = 30;

export async function loadAssessmentsView(projectId: string) {
  const { project, caps } = await loadProjectPage(projectId);
  const history = await listAssessmentHistoryForProject(
    await getDrizzle(),
    project.id,
    HISTORY_LIMIT,
  );
  const jobIds = await jobIdsByAssessment(await getDrizzle(), project.id);
  return { project, caps, history, jobIds };
}
