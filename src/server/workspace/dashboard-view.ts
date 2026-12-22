import "server-only";

import type {
  Alert,
  Assessment,
  EvidenceRecord,
  Finding,
} from "@complyloop/analysis-core/contract/entities";
import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { REQUIREMENT_STATUSES } from "@complyloop/analysis-core/contract/statuses";
import { getDrizzle } from "@complyloop/db/postgres";
import { listUnreadAlertsForProject } from "@complyloop/db/repo/alerts";
import { listAssessmentHistoryForProject } from "@complyloop/db/repo/assessments";
import { listLatestRegressionsForProject } from "@complyloop/db/repo/evidence";

import {
  countByStatus,
  hasPreviewUrl,
  latestAssessmentFor,
  passRatePercent,
} from "@/core/assessment/assessment-helpers";
import { findingsListHref } from "@/core/filter-params/findings";
import { requirementsStatusHref } from "@/core/filter-params/requirements";
import { compareFindingsBySeverity } from "@/core/findings/finding-priority";
import { activeRegressions } from "@/core/requirements/active-regressions";
import { type AppHref, projectPath } from "@/core/routes";
import { navAttentionForProject } from "@/server/reporting/nav-attention";
import type { ProjectCapabilities } from "@/server/workspace/project-capabilities";
import { loadProjectPage } from "@/server/workspace/project-page";
import { getProjectRuntime } from "@/server/workspace/project-runtime";
import {
  requirementsInScope,
  scopedControlIds,
} from "@/server/workspace/project-scope";

export interface DashboardView {
  project: Project;
  caps: ProjectCapabilities;
  latestAssessment: Assessment | undefined;
  counts: Record<(typeof REQUIREMENT_STATUSES)[number], number>;
  openFindings: Finding[];
  openCount: number;
  unreadAlerts: Alert[];
  regressions: EvidenceRecord[];
  recentVerified: EvidenceRecord[];
  recentEvidence: EvidenceRecord[];
  recentChanges: NonNullable<Assessment["changesSincePrevious"]>;
  quickStats: Array<{
    label: string;
    value: string | number;
    href?: AppHref;
    tone:
      "warning" | "success" | "muted" | "signal" | "review" | "unverifiable";
  }>;
  nextAction: {
    title: string;
    description: string;
    cta: string;
    href: AppHref;
  } | null;
  showFirstRun: boolean;
  trend: Array<{ at: string; passRate: number }>;
}

export async function loadDashboardView(
  projectId: string,
): Promise<DashboardView> {
  const { project, caps } = await loadProjectPage(projectId);

  const drizzle = await getDrizzle();
  const scopedIds = scopedControlIds(project);
  const [runtime, attention, unreadAlerts, history, latestRegressions] =
    await Promise.all([
      getProjectRuntime(project.id, {
        findingStatuses: ["open"],
        findingControlIds: scopedIds ? [...scopedIds] : undefined,
        // The header count comes from SQL, so loading the rest buys nothing.
        findingsLimit: 6,
        includeRemediations: false,
        includeAlerts: false,
      }),
      // Loaded rows are capped; the displayed total must stay exact.
      navAttentionForProject(project),
      listUnreadAlertsForProject(drizzle, project.id),
      // `runtime.assessments` holds the latest only, so the trend reads its own history.
      listAssessmentHistoryForProject(drizzle, project.id, 10),
      listLatestRegressionsForProject(drizzle, project.id),
    ]);
  const openCount = attention.openFindings;
  const latestAssessment = latestAssessmentFor(runtime.assessments, project.id);
  const requirements = requirementsInScope(runtime.requirements, project);
  const openFindings = [...runtime.findings].sort(compareFindingsBySeverity);
  const oldestFirstAlerts = [...unreadAlerts].reverse();
  const regressions = activeRegressions(
    latestRegressions,
    requirements,
    project.id,
  );
  const recentVerified = runtime.evidence
    .filter(
      (record) =>
        (record.projectId === project.id || !record.projectId) &&
        (record.kind === "remediation_verified" ||
          record.kind === "remediation_manually_verified" ||
          (record.kind === "finding" && record.detail?.event === "resolved")),
    )
    .slice(-5)
    .reverse();
  const recentEvidence = runtime.evidence
    .filter((record) => record.projectId === project.id || !record.projectId)
    .slice(-6)
    .reverse();
  const recentChanges = latestAssessment?.changesSincePrevious ?? [];

  const trend = history
    .sort((a, b) => (a.completedAt < b.completedAt ? -1 : 1))
    .flatMap((assessment) => {
      const passRate = passRatePercent(assessment.summary);
      return passRate === null
        ? []
        : [{ at: assessment.completedAt, passRate }];
    });

  const counts = countByStatus(requirements, REQUIREMENT_STATUSES);

  const failedCount = counts.failed;
  const hasPreviewUrlValue = hasPreviewUrl(project);
  const showFirstRun = !latestAssessment;
  const passRateValue = passRatePercent(counts);
  const passRate = passRateValue === null ? "—" : `${passRateValue}%`;
  const passRateTone =
    passRateValue === null
      ? ("muted" as const)
      : passRateValue >= 90
        ? ("success" as const)
        : passRateValue >= 70
          ? ("signal" as const)
          : ("review" as const);

  const quickStats: DashboardView["quickStats"] = latestAssessment
    ? [
        {
          label: "Pass rate",
          value: passRate,
          tone: passRateTone,
        },
        {
          label: "Open findings",
          value: openCount,
          href: openCount > 0 ? findingsListHref(project.id) : undefined,
          tone: openCount > 0 ? ("warning" as const) : ("success" as const),
        },
        {
          label: "Failed requirements",
          value: failedCount,
          href:
            failedCount > 0
              ? requirementsStatusHref(project.id, "failed")
              : undefined,
          tone: failedCount > 0 ? ("warning" as const) : ("muted" as const),
        },
        {
          label: "Unable to verify",
          value: counts.unable_to_verify,
          href:
            counts.unable_to_verify > 0
              ? requirementsStatusHref(project.id, "unable_to_verify")
              : undefined,
          tone:
            counts.unable_to_verify > 0
              ? ("unverifiable" as const)
              : ("muted" as const),
        },
      ]
    : [];

  const nextAction: DashboardView["nextAction"] =
    oldestFirstAlerts.length > 0
      ? {
          title: `${oldestFirstAlerts.length} unread alert${oldestFirstAlerts.length === 1 ? "" : "s"}`,
          description:
            "Requirement statuses changed since your last review — confirm each one before it becomes a regression.",
          cta: "Review alerts",
          href: "#regression-alerts-heading",
        }
      : failedCount > 0
        ? {
            title: `${failedCount} failed requirement${failedCount === 1 ? "" : "s"}`,
            description:
              "These requirements have open findings. Fix or dismiss the findings to move them to Passed.",
            cta: "See failed requirements",
            href: requirementsStatusHref(project.id, "failed"),
          }
        : openCount > 0
          ? {
              title: `${openCount} open finding${openCount === 1 ? "" : "s"}`,
              description:
                "Triage the queue in severity order — fix each finding to Verified.",
              cta: "Triage findings",
              href: findingsListHref(project.id, { tab: "open" }),
            }
          : counts.unable_to_verify > 0 && !hasPreviewUrlValue
            ? {
                title: "Unlock live-page checks",
                description: `${counts.unable_to_verify} requirement${counts.unable_to_verify === 1 ? "" : "s"} can't be verified without a live site URL — contrast, landmarks, and page structure stay unchecked.`,
                cta: "Set live site URL",
                href: projectPath(project.id, "settings"),
              }
            : null;

  return {
    project,
    caps,
    latestAssessment,
    counts,
    openFindings,
    openCount,
    unreadAlerts: oldestFirstAlerts,
    regressions,
    recentVerified,
    recentEvidence,
    recentChanges,
    quickStats,
    nextAction,
    showFirstRun,
    trend,
  };
}
