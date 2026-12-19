import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { groupControlsByTheme } from "@complyloop/analysis-core/catalog/control-theme";
import { getDrizzle } from "@complyloop/db/postgres";
import { listRequirementsForProject } from "@complyloop/db/repo/requirements";

import {
  PageActionLink,
  PageContent,
  PageHeader,
} from "@/components/primitives/page-primitives";
import { projectPath } from "@/core/routes";
import { loadAssessmentRun } from "@/server/assessment/assessment-run";
import { displayControl, frameworkForProject } from "@/server/reporting/report";
import { loadProjectPage } from "@/server/workspace/project-page";
import { controlsInScope } from "@/server/workspace/project-scope";

import { NotVerified } from "./_components/not-verified";
import { RunTimeline } from "./_components/run-timeline";

export const metadata: Metadata = { title: "Assessment run" };

export default async function AssessmentRunPage({
  params,
}: {
  params: Promise<{ projectId: string; jobId: string }>;
}) {
  const { projectId, jobId } = await params;
  const { project } = await loadProjectPage(projectId);
  const run = await loadAssessmentRun(project.id, jobId);
  if (!run) notFound();
  const framework = frameworkForProject(project).id;
  const themes = groupControlsByTheme(controlsInScope(project), framework);
  const active = run.job?.status === "queued" || run.job?.status === "running";
  const unverified = new Set(
    active
      ? []
      : (await listRequirementsForProject(await getDrizzle(), project.id))
          .filter((requirement) => requirement.status === "unable_to_verify")
          .map((requirement) => requirement.controlId),
  );
  const notVerified = themes
    .map((group) => ({
      theme: group.label,
      requirements: group.controls
        .filter((control) => unverified.has(control.id))
        .map((control) => {
          const { code, title } = displayControl(control.id, project);
          return { id: control.id, code, title };
        }),
    }))
    .filter((group) => group.requirements.length > 0);
  const labels = Object.fromEntries(
    themes.flatMap((group) =>
      group.controls.flatMap((control) => {
        if (!control.checkId) return [];
        const { code, title, description } = displayControl(
          control.id,
          project,
        );
        const text = { code, title, description, theme: group.label };
        return [[control.checkId, text]];
      }),
    ),
  );

  return (
    <>
      <PageHeader
        title="Assessment run"
        description="Page results are what the live page showed. A requirement can still fail because of the code or your own decisions."
      >
        <PageActionLink href={projectPath(project.id, "assessments")}>
          All assessments
        </PageActionLink>
      </PageHeader>
      <PageContent>
        <RunTimeline
          key={`${jobId}:${run.job?.status}`}
          projectId={project.id}
          jobId={jobId}
          initialJob={run.job}
          initialEvents={run.events}
          labels={labels}
          projectName={project.name}
          routes={project.runtimeRoutes ?? []}
        />
        <NotVerified groups={notVerified} />
      </PageContent>
    </>
  );
}
