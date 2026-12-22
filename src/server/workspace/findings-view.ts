import "server-only";

import { cache } from "react";

import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
import type {
  Finding,
  Remediation,
} from "@complyloop/analysis-core/contract/entities";
import type { Control } from "@complyloop/analysis-core/contract/project-types";
import type { Project } from "@complyloop/analysis-core/contract/project-types";
import type { FindingStatus } from "@complyloop/analysis-core/contract/statuses";
import { getDrizzle } from "@complyloop/db/postgres";
import { listLatestAssessmentForProject } from "@complyloop/db/repo/assessments";
import {
  countFindingsByStatusForList,
  countFindingsByStatusForProject,
  listFindingsPageForProject,
} from "@complyloop/db/repo/findings";
import { listRemediationsForFindings } from "@complyloop/db/repo/remediations";

import {
  findingListPaginationQuery,
  type FindingListParams,
  type FindingsTab,
  hasActiveFindingFilters,
  parseFindingListParams,
} from "@/core/filter-params/findings";
import {
  type PageSlice,
  pageSliceFromQuery,
} from "@/core/filter-params/pagination";
import type { ProjectCapabilities } from "@/server/workspace/project-capabilities";
import { loadProjectPage } from "@/server/workspace/project-page";
import { scopedControlIds } from "@/server/workspace/project-scope";

export interface FindingsView {
  project: Project;
  caps: ProjectCapabilities;
  listParams: FindingListParams;
  activeTab: FindingsTab;
  statusCounts: { open: number; resolved: number; dismissed: number };
  totalFindings: number;
  openSlice: PageSlice<Finding>;
  resolvedSlice: PageSlice<Finding>;
  dismissedSlice: PageSlice<Finding>;
  controls: readonly Control[];
  remediationByFindingId: Map<string, Remediation>;
  paginationQuery: Record<string, string>;
  filtersActive: boolean;
  hasAssessment: boolean;
}

const countFindingsByStatus = cache(async (project: Project) => {
  const scoped = scopedControlIds(project);
  return countFindingsByStatusForProject(
    await getDrizzle(),
    project.id,
    scoped ? [...scoped] : undefined,
  );
});

export function findingSqlFilters(
  project: Project,
  listParams: FindingListParams,
) {
  const scoped = scopedControlIds(project);
  return {
    severity: listParams.severity,
    controlId: listParams.control,
    excludeControlIds: listParams.hide,
    ...(scoped ? { controlIds: [...scoped] } : {}),
    engine: listParams.engine,
    remediation: listParams.remediation,
    ...(listParams.q ? { search: findingSearch(listParams.q) } : {}),
  };
}

function findingSearch(text: string) {
  const needle = text.toLowerCase();
  return {
    text,
    matchingControlIds: shippedCatalog()
      .controls.filter((control) =>
        `${control.code} ${control.title}`.toLowerCase().includes(needle),
      )
      .map((control) => control.id),
  };
}

export async function loadFindingsView(
  projectId: string,
  rawParams: Record<string, string | string[] | undefined>,
): Promise<FindingsView> {
  const listParams = parseFindingListParams(rawParams);
  const { project, caps } = await loadProjectPage(projectId);
  // Never rewrite the requested tab: a shared ?tab=open link must render the open list.
  const activeTab: FindingsTab = listParams.tab;
  const statusForTab: FindingStatus = activeTab;
  const sqlFilters = findingSqlFilters(project, listParams);
  const drizzle = await getDrizzle();
  const [statusCounts, filteredCounts, page, latestAssessments] =
    await Promise.all([
      countFindingsByStatus(project),
      countFindingsByStatusForList(drizzle, project.id, sqlFilters),
      listFindingsPageForProject(drizzle, project.id, {
        statuses: [statusForTab],
        ...sqlFilters,
        page: listParams.page,
      }),
      listLatestAssessmentForProject(drizzle, project.id),
    ]);
  const pageRemediations = await listRemediationsForFindings(
    drizzle,
    page.rows.map((finding) => finding.id),
  );
  const remediationByFindingId = new Map(
    pageRemediations.map((remediation) => [remediation.findingId, remediation]),
  );
  const sliceFor = (status: FindingStatus): PageSlice<Finding> =>
    status === statusForTab
      ? pageSliceFromQuery<Finding>(page.rows, listParams.page, page.total)
      : pageSliceFromQuery<Finding>(
          [],
          listParams.page,
          filteredCounts[status],
        );
  return {
    project,
    caps,
    listParams,
    activeTab,
    statusCounts,
    totalFindings:
      statusCounts.open + statusCounts.resolved + statusCounts.dismissed,
    openSlice: sliceFor("open"),
    resolvedSlice: sliceFor("resolved"),
    dismissedSlice: sliceFor("dismissed"),
    controls: shippedCatalog().controls,
    remediationByFindingId,
    paginationQuery: findingListPaginationQuery(listParams),
    filtersActive: hasActiveFindingFilters(listParams),
    hasAssessment: latestAssessments.some(
      (assessment) => assessment.projectId === project.id,
    ),
  };
}
