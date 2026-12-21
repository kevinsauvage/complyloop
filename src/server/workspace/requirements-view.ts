import "server-only";

import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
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
  countsOfOpenFindingsDetectedAfterForControls,
} from "@complyloop/db/repo/findings";
import { latestAiReviewsByControl } from "@complyloop/db/repo/requirement-ai-reviews";

import { countByStatus } from "@/core/assessment/assessment-helpers";
import {
  type PageSlice,
  paginateSlice,
  parsePageParam,
} from "@/core/filter-params/pagination";
import {
  parseRequirementsQueryParam,
  parseRequirementStatusParam,
} from "@/core/filter-params/requirements";
import { stickyDecisionAt } from "@/core/requirements/masked-findings";
import { exceptionHasLapsed } from "@/core/requirements/requirement-human-determination";
import type { ProjectCapabilities } from "@/server/workspace/project-capabilities";
import { loadProjectPage } from "@/server/workspace/project-page";
import { getProjectRuntime } from "@/server/workspace/project-runtime";

import { aiStatusForOrg } from "../ai/ai-config";

function controlsForPreset(
  controls: readonly Control[],
  presetId: string,
): Control[] {
  const preset = presetById(presetId);
  if (!preset) return [];
  const ids = new Set(preset.controlIds);
  return controls.filter((control) => ids.has(control.id));
}

export interface RequirementsView {
  project: Project;
  caps: ProjectCapabilities;
  statusFilter: ReturnType<typeof parseRequirementStatusParam>;
  query: string | undefined;
  defaultPresetId: string;
  selectedPresetId: string;
  selectedPreset: ReturnType<typeof presetById>;
  frameworkId: string;
  assessed: Requirement[];
  statusCounts: Record<(typeof REQUIREMENT_STATUSES)[number], number>;
  openFindingCounts: Map<string, number>;
  maskedFindingCounts: Map<string, number>;
  lapsedExceptionControlIds: Set<string>;
  filtered: Requirement[];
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
  const statusFilter = parseRequirementStatusParam(rawParams.status);
  const query = parseRequirementsQueryParam(rawParams.q);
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
  // A stale `?presetId=` link must not show a framework other than the one assessments use.
  const selectedPresetId = defaultPresetId;
  const selectedPreset = presetById(selectedPresetId);
  const frameworkId =
    selectedPreset?.frameworkId ?? defaultConnectPreset().frameworkId;

  const requirements = runtime.requirements.filter(
    (requirement) => requirement.projectId === project.id,
  );
  const presetControls = controlsForPreset(
    shippedCatalog().controls,
    selectedPresetId,
  );
  const inScopeIds = new Set(presetControls.map((control) => control.id));
  const assessed = requirements.filter((requirement) =>
    inScopeIds.has(requirement.controlId),
  );

  // Warnings never re-arm a sticky decision: count findings detected after it to show what it masks.
  const maskedByControlId = new Map<string, number>();
  const stickySince = new Map<string, Date>();
  for (const requirement of assessed) {
    const at = stickyDecisionAt(requirement);
    if (at && (openFindingCounts.get(requirement.controlId) ?? 0) > 0) {
      stickySince.set(requirement.controlId, new Date(at));
    }
  }
  if (stickySince.size > 0) {
    const masked = await countsOfOpenFindingsDetectedAfterForControls(
      drizzle,
      project.id,
      [...stickySince.keys()],
      new Date(Math.min(...[...stickySince.values()].map((d) => d.getTime()))),
    );
    for (const [controlId, detail] of masked) {
      const since = stickySince.get(controlId);
      if (since && detail > 0) maskedByControlId.set(controlId, detail);
    }
  }

  const now = Date.now();
  const lapsedExceptionControlIds = new Set(
    assessed
      .filter((requirement) => exceptionHasLapsed(requirement.exception, now))
      .map((requirement) => requirement.controlId),
  );

  const statusCounts = countByStatus(assessed, REQUIREMENT_STATUSES);

  const filtered = statusFilter
    ? assessed.filter((requirement) => requirement.status === statusFilter)
    : assessed;
  const filteredControlIds = new Set(
    filtered.map((requirement) => requirement.controlId),
  );
  const statusControls = presetControls.filter((control) =>
    filteredControlIds.has(control.id),
  );
  const needle = query?.toLowerCase();
  const filteredControls = needle
    ? statusControls.filter((control) =>
        `${control.code} ${control.title}`.toLowerCase().includes(needle),
      )
    : statusControls;

  const page = paginateSlice(
    filteredControls,
    parsePageParam(rawParams.page),
    25,
  );
  const pageControlIds = new Set(page.items.map((control) => control.id));
  const pageRequirements = filtered.filter((requirement) =>
    pageControlIds.has(requirement.controlId),
  );

  const paginationQuery: Record<string, string> = {};
  if (statusFilter) paginationQuery.status = statusFilter;
  if (query) paginationQuery.q = query;

  const targetLabel = selectedPreset?.name ?? "all catalog controls";

  const reviewableIds = page.items
    .map((control) => control.id)
    .filter((id) => reviewCriterionFor(id));
  const [aiReviewsByControl, aiStatus] = await Promise.all([
    latestAiReviewsByControl(drizzle, project.id, reviewableIds),
    aiStatusForOrg(project.orgId),
  ]);

  return {
    aiReviewsByControl,
    aiReviewsAvailable: aiStatus.available && aiStatus.source === "org",
    project,
    caps,
    statusFilter,
    query,
    defaultPresetId,
    selectedPresetId,
    selectedPreset,
    frameworkId,
    assessed,
    statusCounts,
    openFindingCounts,
    maskedFindingCounts: maskedByControlId,
    lapsedExceptionControlIds,
    filtered,
    filteredControls,
    page,
    pageRequirements,
    paginationQuery,
    targetLabel,
  };
}
