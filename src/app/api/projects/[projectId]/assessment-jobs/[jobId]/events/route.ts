import { z } from "zod";

import { entityIdSchema, parseInput } from "@/core/actions/validate";
import { loadAssessmentRun } from "@/server/assessment/assessment-run";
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

  const run = await loadAssessmentRun(
    input.projectId,
    input.jobId,
    input.after,
  );
  return run ? Response.json(run) : notFound();
}
