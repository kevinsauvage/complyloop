"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { parseAssessmentJobsResponse } from "@/core/assessment/assessment-job-guard";
import type { AssessmentJob } from "@/core/assessment/assessment-jobs";
import { usePolling } from "@/hooks/use-polling";

import { AssessmentJobStatus } from "./assessment-job-status";

function hasActiveJob(jobs: AssessmentJob[]): boolean {
  return jobs.some(
    (job) => job.status === "queued" || job.status === "running",
  );
}

export function useLiveAssessmentJobs(
  projectId: string,
  initialJobs: AssessmentJob[],
) {
  const router = useRouter();
  const [jobs, setJobs] = useState(initialJobs);
  const [pollError, setPollError] = useState<string | null>(null);

  usePolling(hasActiveJob(jobs), {
    url: () => `/api/projects/${projectId}/assessment-jobs`,
    onData: (body) => {
      const next = parseAssessmentJobsResponse(body);
      setPollError(null);
      setJobs(next);
      if (!hasActiveJob(next)) router.refresh();
    },
    onError: () => setPollError("Could not refresh assessment job status."),
  });

  return { jobs, pollError };
}

export function AssessmentJobStatusLive({
  projectId,
  initialJobs,
  canRetry,
  canCancel,
}: {
  projectId: string;
  initialJobs: AssessmentJob[];
  canRetry: boolean;
  canCancel: boolean;
}) {
  const { jobs, pollError } = useLiveAssessmentJobs(projectId, initialJobs);
  return (
    <AssessmentJobStatus
      projectId={projectId}
      jobs={jobs.filter(
        (job) => job.status !== "succeeded" && job.status !== "cancelled",
      )}
      canRetry={canRetry}
      canCancel={canCancel}
      pollError={pollError}
    />
  );
}
