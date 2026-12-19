import type { Metadata } from "next";
import { Suspense } from "react";

import { CopyTextButton } from "@/components/primitives/copy-text-button";
import { FormattedDateTime } from "@/components/primitives/formatted-datetime";
import {
  PageActionLink,
  PageSection,
} from "@/components/primitives/page-primitives";
import { hasPreviewUrl } from "@/core/assessment/assessment-helpers";
import { projectPath } from "@/core/routes";
import { displayControl } from "@/server/reporting/report";
import { statusSummary } from "@/server/reporting/status-summary";
import { requestOrigin } from "@/server/request-origin";
import { loadDashboardView } from "@/server/workspace/dashboard-view";

import { AssessmentTrend } from "./_components/assessment-trend";
import {
  DashboardActivityFeed,
  DashboardChangesCard,
  DashboardFindingsQueue,
  DashboardRegressionsBanner,
} from "./_components/dashboard-activity-sections";
import { DashboardAlertsCard } from "./_components/dashboard-alerts-card";
import { DashboardAssessmentStatus } from "./_components/dashboard-assessment-status";
import { DashboardOverview } from "./_components/dashboard-overview";
import { DashboardStatusCounts } from "./_components/dashboard-status-counts";
import {
  FirstAssessmentChecklist,
  UnableToVerifyRuntimeHint,
} from "./_components/first-assessment-checklist";
import { RuntimeCoverageChip } from "./_components/runtime-coverage-chip";

export const metadata: Metadata = {
  title: "Dashboard",
  description:
    "Compliance snapshot, pipeline activity, and next actions for this project.",
};

// Manual runs only enqueue (see `runAssessmentAction`): the click resolves
// fast and the scan drains through the GitHub Actions worker queue, so this
// segment needs no extended timeout.

export default async function DashboardPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const view = await loadDashboardView(projectId);

  const { caps } = view;

  const {
    project,
    latestAssessment,
    counts,
    openFindings,
    openCount,
    unreadAlerts,
    regressions,
    recentVerified,
    recentEvidence,
    recentChanges,
    quickStats,
    nextAction,
    showFirstRun,
    trend,
  } = view;
  const controlById = (controlId: string) => displayControl(controlId, project);
  // Alerts, regressions and the findings queue already carry their own next
  // step, and the loader's next action restates one of them. Only the
  // preview-URL gap has no other home on this page.
  const showNextAction =
    Boolean(nextAction) && unreadAlerts.length === 0 && openCount === 0;

  const copySummary = latestAssessment ? (
    <CopyTextButton
      label="Copy summary"
      icon="summary"
      description="status update for Slack or a PR"
      text={statusSummary({
        project,
        latestAssessment,
        counts,
        trend,
        openCount,
        regressionCount: regressions.length,
        topFindings: openFindings.map((finding) => ({
          finding,
          control: controlById(finding.controlId),
        })),
        origin: await requestOrigin(),
      })}
    />
  ) : null;

  return (
    <div className="flex flex-col gap-6">
      <DashboardOverview
        // The project header above names the project and its repository.
        title="Dashboard"
        description={
          latestAssessment ? (
            <>
              Assessed <FormattedDateTime iso={latestAssessment.completedAt} />{" "}
              · {latestAssessment.filesScanned} files
            </>
          ) : (
            "Not assessed yet"
          )
        }
        stats={quickStats}
        meta={
          latestAssessment ? (
            <RuntimeCoverageChip
              projectId={project.id}
              project={project}
              engines={latestAssessment.engines}
              compact
              canConnect={caps.canConnect}
            />
          ) : null
        }
        actions={
          latestAssessment ? (
            <>
              {copySummary}
              <PageActionLink href={projectPath(project.id, "assessments")}>
                View assessments
              </PageActionLink>
            </>
          ) : undefined
        }
      />

      <Suspense fallback={null}>
        <DashboardAssessmentStatus projectId={project.id} />
      </Suspense>

      {showFirstRun ? (
        <FirstAssessmentChecklist
          project={project}
          canAssess={caps.canAssess}
          canConnect={caps.canConnect}
        />
      ) : null}

      {latestAssessment ? (
        <>
          {unreadAlerts.length > 0 ? (
            <DashboardAlertsCard
              alerts={unreadAlerts}
              project={project}
              canMarkRead={caps.canRemediate}
            />
          ) : (
            <>
              <DashboardRegressionsBanner
                projectId={project.id}
                regressions={regressions}
                controlById={controlById}
              />
              {showNextAction && nextAction ? (
                <section
                  aria-labelledby="next-action-heading"
                  className="surface-panel rounded-xl border-signal/30 bg-signal/5 px-4 py-3 sm:px-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0">
                      <h2
                        id="next-action-heading"
                        className="text-sm font-semibold tracking-tight"
                      >
                        {nextAction.title}
                      </h2>
                      <p className="mt-0.5 max-w-2xl text-sm text-muted-foreground">
                        {nextAction.description}
                      </p>
                    </div>
                    <PageActionLink href={nextAction.href}>
                      {nextAction.cta}
                    </PageActionLink>
                  </div>
                </section>
              ) : null}
            </>
          )}

          <PageSection
            title="Compliance snapshot"
            description="Requirement statuses from your latest assessment."
            className="pt-0"
          >
            <UnableToVerifyRuntimeHint
              projectId={project.id}
              count={counts.unable_to_verify}
              hasPreviewUrl={hasPreviewUrl(project)}
              runtimeError={latestAssessment.engines?.runtimeError}
            />
            <div className="surface-panel overflow-hidden rounded-xl">
              {/* The trend needs two runs; until then the counts take the
                  full width instead of leaving an empty column. */}
              <div className="grid divide-y divide-border/60 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                <div
                  className={
                    trend.length >= 2
                      ? "p-4 sm:p-5 lg:col-span-7"
                      : "p-4 sm:p-5 lg:col-span-12"
                  }
                >
                  <DashboardStatusCounts
                    projectId={project.id}
                    counts={counts}
                  />
                </div>
                {trend.length >= 2 ? (
                  <div className="p-4 sm:p-5 lg:col-span-5">
                    <AssessmentTrend trend={trend} />
                  </div>
                ) : null}
              </div>
            </div>
          </PageSection>

          <div className="grid items-start gap-4 lg:grid-cols-12">
            <div className="flex min-w-0 flex-col gap-4 lg:col-span-7">
              <DashboardFindingsQueue
                projectId={project.id}
                openFindings={openFindings}
                openCount={openCount}
                controlById={controlById}
              />
              <DashboardChangesCard recentChanges={recentChanges} />
            </div>

            <div className="flex min-w-0 flex-col gap-4 lg:col-span-5">
              <DashboardActivityFeed
                projectId={project.id}
                recentVerified={recentVerified}
                recentEvidence={recentEvidence}
              />
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
