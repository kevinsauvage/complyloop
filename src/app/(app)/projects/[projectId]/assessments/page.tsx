import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { FormattedDateTime } from "@/components/primitives/formatted-datetime";
import {
  EmptyState,
  PageContent,
  PageHeader,
} from "@/components/primitives/page-primitives";
import { PermissionNotice } from "@/components/primitives/permission-notice";
import { assessmentRunPath } from "@/core/routes";
import { loadAssessmentsView } from "@/server/workspace/assessments-view";

import { AssessmentJobsSection } from "./_components/assessment-jobs-section";
import { AssessmentRunForm } from "./_components/assessment-run-form";

export const metadata: Metadata = {
  title: "Assessments",
  description: "Run an assessment and review past runs.",
};

function duration(startedAt: string, completedAt: string): string {
  const seconds = Math.round(
    (Date.parse(completedAt) - Date.parse(startedAt)) / 1000,
  );
  return seconds < 60
    ? `${seconds} s`
    : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export default async function AssessmentsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const { project, caps, history, jobIds } =
    await loadAssessmentsView(projectId);

  return (
    <>
      <PageHeader
        title="Assessments"
        description="Runs happen on the worker, so you can leave this page and come back."
      >
        {caps.canAssess ? <AssessmentRunForm projectId={project.id} /> : null}
      </PageHeader>
      <PageContent>
        {caps.canAssess ? null : (
          <PermissionNotice>
            View-only role — you can browse results but not run assessments.
          </PermissionNotice>
        )}
        <Suspense fallback={null}>
          <AssessmentJobsSection
            projectId={project.id}
            canRetry={caps.canAssess}
            canCancel={caps.canAssess}
          />
        </Suspense>
        {history.length === 0 ? (
          <EmptyState title="No completed assessment yet" variant="first-run">
            <p>Finished runs are listed here.</p>
          </EmptyState>
        ) : (
          <ul
            className="surface-panel divide-y divide-border/60 rounded-xl"
            aria-label="Assessment history"
          >
            {history.map((run) => (
              <li
                key={run.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm"
              >
                <FormattedDateTime
                  iso={run.completedAt}
                  className="font-mono text-xs"
                />
                <span className="ml-auto text-muted-foreground">
                  {run.filesScanned} files
                  {run.engines?.runtime
                    ? ` · ${run.engines.runtimePagesScanned ?? 0} live pages`
                    : " · code only"}
                  {" · "}
                  {duration(run.startedAt, run.completedAt)}
                </span>
                {jobIds.has(run.id) ? (
                  <Link
                    href={assessmentRunPath(project.id, jobIds.get(run.id)!)}
                    className="underline underline-offset-4"
                  >
                    Open
                    <span className="sr-only">
                      {" "}
                      run of <FormattedDateTime iso={run.completedAt} />
                    </span>
                  </Link>
                ) : null}
                {run.engines?.runtimeError ? (
                  <span className="basis-full text-xs text-destructive">
                    Live site audit failed
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </PageContent>
    </>
  );
}
