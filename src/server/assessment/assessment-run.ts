import "server-only";

import { getDrizzle } from "@complyloop/db/postgres";
import { listJobEvents } from "@complyloop/db/repo/assessment-job-events";
import {
  findAssessmentJobById,
  isAssessmentJobId,
} from "@complyloop/db/repo/assessment-jobs";

import {
  type AssessmentJobEvent,
  assessmentJobEventSchema,
} from "@/core/assessment/assessment-job-events";

import { jobFromRow, publicAssessmentJobView } from "./assessment-jobs";

/**
 * One run's public job view and log, or null when the job is not this
 * project's. The job is null once the queue has deleted it.
 */
export async function loadAssessmentRun(
  projectId: string,
  jobId: string,
  afterId = 0,
) {
  if (!isAssessmentJobId(jobId)) return null;
  const drizzle = await getDrizzle();
  const row = await findAssessmentJobById(drizzle, jobId);
  if (row && row.projectId !== projectId) return null;
  const events: AssessmentJobEvent[] = (
    await listJobEvents(drizzle, projectId, jobId, afterId)
  ).flatMap((event) => {
    const parsed = assessmentJobEventSchema.safeParse(event);
    return parsed.success ? [parsed.data] : [];
  });
  if (!row && events.length === 0 && afterId === 0) return null;
  return {
    job: row ? publicAssessmentJobView(jobFromRow(row)) : null,
    events,
  };
}
