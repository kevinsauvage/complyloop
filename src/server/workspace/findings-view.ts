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
  type FilterFindingsContext,
  findingListPaginationQuery,
  type FindingListParams,
  type FindingsTab,
  hasActiveFindingFilters,
  orderFindingsForList,
  parseFindingListParams,
} from "@/core/filter-params/findings";
import {
  type PageSlice,
  pageSliceFromQuery,
  paginateSlice,
} from "@/core/filter-params/pagination";
import type { ProjectCapabilities } from "@/server/workspace/project-capabilities";
import { loadProjectPage } from "@/server/workspace/project-page";
import { getProjectRuntime } from "@/server/workspace/project-runtime";
import {
  findingsInScope,
  scopedControlIds,
} from "@/server/workspace/project-scope";

export interface FindingsView {
  project: Project;
  caps: ProjectCapabilities;
  listParams: FindingListParams;
  activeTab: FindingsTab;
  statusCounts: { open: number; resolved: number; dismissed: number };
  totalFindings: number;
  /** The UI must ask to refine filters instead of paging a partial set. */
  findingsTruncated: boolean;
  openSlice: PageSlice<Finding>;
  resolvedSlice: PageSlice<Finding>;
  dismissedSlice: PageSlice<Finding>;
  findings: Finding[];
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

/**
 * SQL fast path, or a bounded fallback when free text must match catalog text SQL cannot see.
 * Both use the same severity-first order.
 */
export async function loadFindingsView(
  projectId: string,
  rawParams: Record<string, string | string[] | undefined>,
): Promise<FindingsView> {
  const listParams = parseFindingListParams(rawParams);
  const { project, caps } = await loadProjectPage(projectId);

  // Never rewrite the requested tab: a shared ?tab=open link must render the open list.
  const activeTab: FindingsTab = listParams.tab;
  const statusForTab: FindingStatus = activeTab;

  const needsJsFiltering = Boolean(listParams.q);
  if (!needsJsFiltering) {
    return loadFindingsViewFast(project, caps, listParams, activeTab);
  }

  const findingStatuses: FindingStatus[] =
    statusForTab === "open" ? ["open"] : ["open", statusForTab];
  const [statusCounts, runtime] = await Promise.all([
    countFindingsByStatus(project),
    getProjectRuntime(project.id, { findingStatuses }),
  ]);
  const totalFindings =
    statusCounts.open + statusCounts.resolved + statusCounts.dismissed;

  const findings = findingsInScope(runtime.findings, project);
  // Compare against exact SQL counts so truncation is surfaced, never silent.
  const loadedByStatus = new Map<FindingStatus, number>();
  for (const finding of findings) {
    loadedByStatus.set(
      finding.status,
      (loadedByStatus.get(finding.status) ?? 0) + 1,
    );
  }
  const findingsTruncated =
    statusCounts.open > (loadedByStatus.get("open") ?? 0) ||
    (statusForTab !== "open" &&
      statusCounts[statusForTab] > (loadedByStatus.get(statusForTab) ?? 0));

  const remediationByFindingId = new Map(
    runtime.remediations.map((remediation) => [
      remediation.findingId,
      remediation,
    ]),
  );
  const controls = shippedCatalog().controls;
  const filterContext: FilterFindingsContext = {
    controls,
    remediationStatusFor: (findingId) =>
      remediationByFindingId.get(findingId)?.status,
  };

  const byStatus = (status: FindingStatus): Finding[] =>
    orderFindingsForList(findings, status, listParams, filterContext);

  const openSlice = paginateSlice(byStatus("open"), listParams.page);
  const resolvedSlice = findingStatuses.includes("resolved")
    ? paginateSlice(byStatus("resolved"), listParams.page)
    : pageSliceFromQuery<Finding>([], listParams.page, statusCounts.resolved);
  const dismissedSlice = findingStatuses.includes("dismissed")
    ? paginateSlice(byStatus("dismissed"), listParams.page)
    : pageSliceFromQuery<Finding>([], listParams.page, statusCounts.dismissed);
  const paginationQuery = findingListPaginationQuery(listParams);

  const hasAssessment = runtime.assessments.some(
    (assessment) => assessment.projectId === project.id,
  );

  return {
    project,
    caps,
    listParams,
    activeTab,
    statusCounts,
    totalFindings,
    findingsTruncated,
    openSlice,
    resolvedSlice,
    dismissedSlice,
    findings,
    controls,
    remediationByFindingId,
    paginationQuery,
    filtersActive: hasActiveFindingFilters(listParams),
    hasAssessment,
  };
}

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
  };
}

async function loadFindingsViewFast(
  project: Project,
  caps: ProjectCapabilities,
  listParams: FindingListParams,
  activeTab: FindingsTab,
): Promise<FindingsView> {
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
    findingsTruncated: false,
    openSlice: sliceFor("open"),
    resolvedSlice: sliceFor("resolved"),
    dismissedSlice: sliceFor("dismissed"),
    findings: [],
    controls: shippedCatalog().controls,
    remediationByFindingId,
    paginationQuery: findingListPaginationQuery(listParams),
    filtersActive: hasActiveFindingFilters(listParams),
    hasAssessment: latestAssessments.some(
      (assessment) => assessment.projectId === project.id,
    ),
  };
}
