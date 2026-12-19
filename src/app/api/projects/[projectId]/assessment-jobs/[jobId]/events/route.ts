import { z } from "zod";

import { entityIdSchema, parseInput } from "@/core/actions/validate";
import { loadAssessmentRun } from "@/server/assessment/assessment-run";
import { getSession } from "@/server/auth-session";
import { assertJobPollRateLimit, RateLimitError } from "@/server/rate-limit";
import { viewerCanViewProject } from "@/server/workspace/workspace";

const inputSchema = z.object({
  projectId: entityIdSchema,
  jobId: z.uuid(),
  after: z.coerce.number().int().min(0),
});

const notFound = () => Response.json({ error: "Not found." }, { status: 404 });

export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string; jobId: string }> },
): Promise<Response> {
  let input: z.infer<typeof inputSchema>;
  try {
    input = parseInput(inputSchema, {
      ...(await params),
      after: new URL(request.url).searchParams.get("after") ?? 0,
    });
  } catch {
    return notFound();
  }
  if (!(await viewerCanViewProject(input.projectId))) return notFound();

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

  const run = await loadAssessmentRun(
    input.projectId,
    input.jobId,
    input.after,
  );
  return run ? Response.json(run) : notFound();
}
