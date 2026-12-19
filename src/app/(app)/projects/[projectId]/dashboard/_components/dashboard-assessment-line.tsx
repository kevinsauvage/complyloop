"use client";

import Link from "next/link";

import type { AssessmentJob } from "@/core/assessment/assessment-jobs";
import { projectPath } from "@/core/routes";

import { stalledQueueAgeMs } from "../../assessments/_components/assessment-job-status";
import { useLiveAssessmentJobs } from "../../assessments/_components/assessment-job-status-live";

/** Polls so the dashboard refreshes itself when a run finishes. */
export function DashboardAssessmentLine({
  projectId,
  initialJobs,
}: {
  projectId: string;
  initialJobs: AssessmentJob[];
}) {
  const { jobs } = useLiveAssessmentJobs(projectId, initialJobs);
  const active = jobs.find(
    (job) => job.status === "queued" || job.status === "running",
  );
  // Jobs come newest first.
  const failed = !active && jobs[0]?.status === "failed";
  if (!active && !failed) return null;
  let text = "Last assessment failed";
  if (active) {
    text = `Assessment ${active.status === "running" ? "running" : "queued"}`;
    if (stalledQueueAgeMs(jobs) !== null) text += " · worker may be stopped";
  }
  return (
    <p
      className="text-sm text-muted-foreground"
      role="status"
      suppressHydrationWarning
    >
      {text} ·{" "}
      <Link
        href={projectPath(projectId, "assessments")}
        className="underline underline-offset-4 hover:text-foreground"
      >
        {failed ? "View" : "Watch"}
      </Link>
    </p>
  );
}
