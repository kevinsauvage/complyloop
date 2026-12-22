import "server-only";

import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
import {
  controlForDisplay,
  groupControlsByTheme,
} from "@complyloop/analysis-core/catalog/control-theme";
import {
  defaultConnectPreset,
  presetById,
  projectDefaultPresetId,
} from "@complyloop/analysis-core/catalog/registry";
import { reviewCriterionFor } from "@complyloop/analysis-core/catalog/rgaa/review-criteria";
import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";
import type { Requirement } from "@complyloop/analysis-core/contract/entities";
import type {
  Control,
  Project,
} from "@complyloop/analysis-core/contract/project-types";
import { REQUIREMENT_STATUSES } from "@complyloop/analysis-core/contract/statuses";
import { getDrizzle } from "@complyloop/db/postgres";
import {
  countOpenFindingsByControlForProject,
  countOpenFindingsDetectedAfter,
} from "@complyloop/db/repo/findings";
import { latestAiReviewsByControl } from "@complyloop/db/repo/requirement-ai-reviews";

import { countByStatus } from "@/core/assessment/assessment-helpers";
import {
  type PageSlice,
  paginateSlice,
  parsePageParam,
} from "@/core/filter-params/pagination";
import {
  parseRequirementFilters,
  type RequirementAiFilter,
  type RequirementFilters,
  type RequirementNeedFilter,
} from "@/core/filter-params/requirements";
import { stickyDecisionAt } from "@/core/requirements/masked-findings";
import { exceptionHasLapsed } from "@/core/requirements/requirement-human-determination";
import type { ProjectCapabilities } from "@/server/workspace/project-capabilities";
import { loadProjectPage } from "@/server/workspace/project-page";
import { getProjectRuntime } from "@/server/workspace/project-runtime";

import { aiStatusForOrg } from "../ai/ai-config";
import { controlUnverifiableReason } from "./unverifiable-reason";

function needOf(
  requirement: Requirement,
  control: Control,
  project: Project,
): RequirementNeedFilter | null {
  if (requirement.status !== "unable_to_verify") return null;
  const reason = controlUnverifiableReason(control, project);
  switch (reason) {
    case "needs_preview_url":
    case "runtime_only_pending":
    case "runtime_not_tied":
      return "live_site";
    case "needs_human_review":
    case "needs_pertinence_review":
    case "needs_heuristic_review":
    case "non_scorable":
      return "person";
    default: {
      const unknown: never = reason;
      throw new Error(`Unhandled unable-to-verify reason: ${String(unknown)}`);
    }
  }
}

function isUndecided(review: RequirementAiReview | undefined): boolean {
  return (
    review?.status === "queued" ||
    review?.status === "ready" ||
    review?.status === "failed"
  );
}

function controlsForPreset(
  controls: readonly Control[],
  presetId: string,
): Control[] {
  const selectedPreset = presetById(presetId);
  if (!selectedPreset) return [];
  const ids = new Set(selectedPreset.controlIds);
  return controls.filter((control) => ids.has(control.id));
}

export interface RequirementsView {
  project: Project;
  caps: ProjectCapabilities;
  filters: RequirementFilters;
  topics: { value: string; label: string; count: number }[];
  aiOptions: { value: RequirementAiFilter; count: number }[];
  needOptions: { value: RequirementNeedFilter; count: number }[];
  defaultPresetId: string;
  selectedPreset: ReturnType<typeof presetById>;
  frameworkId: string;
  assessed: Requirement[];
  statusCounts: Record<(typeof REQUIREMENT_STATUSES)[number], number>;
  openFindingCounts: Map<string, number>;
  maskedFindingCounts: Map<string, number>;
  lapsedExceptionControlIds: Set<string>;
  filteredControls: Control[];
  page: PageSlice<Control>;
  pageRequirements: Requirement[];
  paginationQuery: Record<string, string>;
  targetLabel: string;
  aiReviewsByControl: Map<string, RequirementAiReview>;
  aiReviewsAvailable: boolean;
}

export async function loadRequirementsView(
  projectId: string,
  rawParams: Record<string, string | string[] | undefined>,
): Promise<RequirementsView> {
  const { project, caps } = await loadProjectPage(projectId);

  const drizzle = await getDrizzle();
  const [runtime, openFindingCounts] = await Promise.all([
    getProjectRuntime(project.id, {
      findingStatuses: [],
      includeRemediations: false,
      includeAlerts: false,
      includeEvidence: false,
    }),
    // Counts come from SQL: the row load is capped, but badges must stay exact.
    countOpenFindingsByControlForProject(drizzle, project.id),
  ]);
  const defaultPresetId = projectDefaultPresetId(project);
  const selectedPreset = presetById(defaultPresetId);
  const frameworkId =
    selectedPreset?.frameworkId ?? defaultConnectPreset().frameworkId;

  const requirements = runtime.requirements.filter(
    (requirement) => requirement.projectId === project.id,
  );
  const presetControls = controlsForPreset(
    shippedCatalog().controls,
    defaultPresetId,
  );
  const inScopeIds = new Set(presetControls.map((control) => control.id));
  const assessed = requirements.filter((requirement) =>
    inScopeIds.has(requirement.controlId),
  );

  // Warnings never re-arm a sticky decision: count findings detected after it to show what it masks.
  const stickySince = new Map<string, Date>();
  for (const requirement of assessed) {
    const at = stickyDecisionAt(requirement);
    if (at && (openFindingCounts.get(requirement.controlId) ?? 0) > 0) {
      stickySince.set(requirement.controlId, new Date(at));
    }
  }
  const maskedByControlId = await countOpenFindingsDetectedAfter(
    drizzle,
    project.id,
    stickySince,
  );

  const now = Date.now();
  const lapsedExceptionControlIds = new Set(
    assessed
      .filter((requirement) => exceptionHasLapsed(requirement.exception, now))
      .map((requirement) => requirement.controlId),
  );

  const [aiReviewsByControl, aiStatus] = await Promise.all([
    latestAiReviewsByControl(
      drizzle,
      project.id,
      presetControls
        .map((control) => control.id)
        .filter((id) => reviewCriterionFor(id)),
    ),
    aiStatusForOrg(project.orgId),
  ]);

  const requirementByControlId = new Map(
    assessed.map((requirement) => [requirement.controlId, requirement]),
  );
  const rows = groupControlsByTheme(presetControls, frameworkId).flatMap(
    (theme) =>
      theme.controls.flatMap((control) => {
        const requirement = requirementByControlId.get(control.id);
        if (!requirement) return [];
        const { code, secondaryCode } = controlForDisplay(control, frameworkId);
        return [
          {
            control,
            requirement,
            topic: { id: theme.id, label: theme.label },
            aiAvailable: reviewCriterionFor(control.id) !== undefined,
            aiUndecided: isUndecided(aiReviewsByControl.get(control.id)),
            need: needOf(requirement, control, project),
            text: `${code} ${secondaryCode} ${control.title} ${control.description}`.toLowerCase(),
          },
        ];
      }),
  );

  const topicCounts = new Map<string, { label: string; count: number }>();
  for (const { topic } of rows) {
    const entry = topicCounts.get(topic.id) ?? { label: topic.label, count: 0 };
    entry.count += 1;
    topicCounts.set(topic.id, entry);
  }
  const topics = [...topicCounts].map(([value, entry]) => ({
    value,
    ...entry,
  }));

  const filters = parseRequirementFilters(rawParams, [...topicCounts.keys()]);
  const needle = filters.q?.toLowerCase();
  const matching = rows.filter(
    (row) =>
      (!needle || row.text.includes(needle)) &&
      (!filters.topic || row.topic.id === filters.topic) &&
      (!filters.need || row.need === filters.need) &&
      (filters.ai !== "available" || row.aiAvailable) &&
      (filters.ai !== "undecided" || row.aiUndecided),
  );
  // Counted before the status filter, so each count is what choosing that status shows.
  const statusCounts = countByStatus(
    matching.map((row) => row.requirement),
    REQUIREMENT_STATUSES,
  );
  const shown = matching.filter(
    (row) => !filters.status || row.requirement.status === filters.status,
  );
  const filteredControls = shown.map((row) => row.control);

  const page = paginateSlice(
    filteredControls,
    parsePageParam(rawParams.page),
    25,
  );
  const pageRequirements = page.items.flatMap(
    (control) => requirementByControlId.get(control.id) ?? [],
  );

  const paginationQuery: Record<string, string> = Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value !== undefined),
  );

  const targetLabel = selectedPreset?.name ?? "all catalog controls";

  return {
    aiReviewsByControl,
    aiReviewsAvailable: aiStatus.available && aiStatus.source === "org",
    project,
    caps,
    filters,
    topics,
    aiOptions: [
      { value: "available", count: rows.filter((r) => r.aiAvailable).length },
      { value: "undecided", count: rows.filter((r) => r.aiUndecided).length },
    ],
    needOptions: [
      {
        value: "person",
        count: rows.filter((r) => r.need === "person").length,
      },
      {
        value: "live_site",
        count: rows.filter((r) => r.need === "live_site").length,
      },
    ],
    defaultPresetId,
    selectedPreset,
    frameworkId,
    assessed,
    statusCounts,
    openFindingCounts,
    maskedFindingCounts: maskedByControlId,
    lapsedExceptionControlIds,
    filteredControls,
    page,
    pageRequirements,
    paginationQuery,
    targetLabel,
  };
}
