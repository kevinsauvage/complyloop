import "server-only";

import { getDrizzle } from "@complyloop/db/postgres";
import { appendJobEvent } from "@complyloop/db/repo/assessment-job-events";

import type { AssessmentJobEvent } from "@/core/assessment/assessment-job-events";

import { reportWarning } from "../observability";
import type { AssessmentJob } from "./assessment-jobs";

const FLUSH_CAP_MS = 5_000;

type NewEvent = AssessmentJobEvent extends infer Event
  ? Event extends AssessmentJobEvent
    ? Pick<Event, "kind" | "detail">
    : never
  : never;

/** Ordered, best-effort log writes: losing one must never fail the run. */
export function createJobProgress(job: AssessmentJob): {
  emit: (event: NewEvent) => void;
  flush: () => Promise<void>;
} {
  let chain: Promise<void> = Promise.resolve();
  return {
    emit(event) {
      const at = new Date().toISOString();
      chain = chain
        .then(async () =>
          appendJobEvent(await getDrizzle(), {
            ...event,
            at,
            jobId: job.id,
            projectId: job.projectId,
            attempt: job.attempts,
          }),
        )
        .catch((error: unknown) => {
          reportWarning("Assessment progress write failed", {
            code: "assessment_progress_write_failed",
            jobId: job.id,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    },
    async flush() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        chain,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, FLUSH_CAP_MS);
        }),
      ]);
      clearTimeout(timer);
    },
  };
}
