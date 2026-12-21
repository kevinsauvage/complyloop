import { z } from "zod";

import { entityIdSchema, parseInput } from "@/core/actions/validate";
import {
  publicAssessmentJobView,
  recentAssessmentJobsForProject,
} from "@/server/assessment/assessment-jobs";
import { getSession } from "@/server/auth-session";
import { assertJobPollRateLimit, RateLimitError } from "@/server/rate-limit";
import { viewerCanViewProject } from "@/server/workspace/workspace";

const assessmentJobsParamsSchema = z.object({
  projectId: entityIdSchema,
});

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const rawParams = await params;
  let projectId: string;
  try {
    projectId = parseInput(assessmentJobsParamsSchema, rawParams).projectId;
  } catch {
    return Response.json({ error: "Not found." }, { status: 404 });
  }
  // Polled every few seconds: authorize with one project row, not the full tenancy load.
  if (!(await viewerCanViewProject(projectId))) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  const userId = (await getSession())?.user?.id;
  if (userId) {
    try {
      await assertJobPollRateLimit(userId);
    } catch (error) {
      if (!(error instanceof RateLimitError)) throw error;
      return Response.json(
        { error: "Too many requests. Try again shortly." },
        { status: 429 },
      );
    }
  }

  const jobs = (await recentAssessmentJobsForProject(projectId)).map(
    publicAssessmentJobView,
  );
  return Response.json({ jobs });
}
