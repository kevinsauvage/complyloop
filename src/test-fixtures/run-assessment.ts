import {
  type AssessmentRunResult,
  reconcileAssessment,
  type RunAssessmentOptions,
} from "@/server/assessment/assessment";
import { scanAssessment } from "@/server/assessment/assessment-scan";
import type { AssessmentPipelineInput } from "@/server/assessment/assessment-scratch";

export async function runAssessment(
  input: AssessmentPipelineInput,
  options: RunAssessmentOptions,
): Promise<AssessmentRunResult> {
  const scan = await scanAssessment(input, options);
  return reconcileAssessment(input, scan, options);
}
