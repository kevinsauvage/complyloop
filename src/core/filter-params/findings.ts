import { type AssessmentEngine } from "@complyloop/analysis-core/contract/finding-types";
import { isOneOf } from "@complyloop/analysis-core/contract/literal-sets";
import {
  REMEDIATION_STATUSES,
  type RemediationStatus,
  type Severity,
} from "@complyloop/analysis-core/contract/statuses";

import { SEVERITY_ORDER } from "../findings/finding-priority";
import { projectFindingPath, type ProjectHref, projectPath } from "../routes";
import { parsePageParam } from "./pagination";
import { firstParam } from "./params";

const FINDINGS_TABS = ["open", "resolved", "dismissed"] as const;

export type FindingsTab = (typeof FINDINGS_TABS)[number];

const SEVERITIES = SEVERITY_ORDER;

export interface FindingListParams {
  q?: string;
  severity?: Severity;
  engine?: AssessmentEngine;
  remediation?: RemediationStatus;
  control?: string;
  hide?: string[];
  tab: FindingsTab;
  page: number;
}

/** Filter params that are preserved on pagination links (excludes `tab` and `page`). */
export type FindingListFilters = Pick<
  FindingListParams,
  "q" | "severity" | "engine" | "remediation" | "control" | "hide"
>;

const ENGINE_VALUES = ["ast", "runtime"] as const;

export function parseFindingListParams(
  raw: Record<string, string | string[] | undefined>,
): FindingListParams {
  const q = firstParam(raw.q);
  const severity = firstParam(raw.severity);
  const engine = firstParam(raw.engine);
  const remediation = firstParam(raw.remediation);
  const control = firstParam(raw.control);
  const hide = [
    ...new Set(
      (firstParam(raw.hide) ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  const tab = firstParam(raw.tab);
  return {
    q: q?.trim() || undefined,
    severity: isOneOf(SEVERITIES, severity) ? severity : undefined,
    engine: isOneOf(ENGINE_VALUES, engine) ? engine : undefined,
    remediation: isOneOf(REMEDIATION_STATUSES, remediation)
      ? remediation
      : undefined,
    control: control || undefined,
    hide: hide.length > 0 ? hide : undefined,
    // Unknown tabs (including the removed `by_cause`) fall back to `open`,
    // so old bookmarks and dashboard links keep working.
    tab: isOneOf(FINDINGS_TABS, tab) ? tab : "open",
    page: parsePageParam(raw.page),
  };
}

export function hasActiveFindingFilters(params: FindingListFilters): boolean {
  return Boolean(
    params.q ||
    params.severity ||
    params.engine ||
    params.remediation ||
    params.control ||
    params.hide?.length,
  );
}

export function findingsListHref(
  projectId: string,
  params?: Partial<FindingListParams>,
): ProjectHref {
  const merged: FindingListParams = { tab: "open", page: 1, ...params };
  const qs = new URLSearchParams(findingListQueryWithPage(merged)).toString();
  const base = projectPath(projectId, "findings");
  return qs ? `${base}?${qs}` : base;
}

/** Query params preserved on pagination links (excludes `page`). */
export function findingListPaginationQuery(
  params: FindingListParams,
): Record<string, string> {
  const query: Record<string, string> = {};
  if (params.q) query.q = params.q;
  if (params.severity) query.severity = params.severity;
  if (params.engine) query.engine = params.engine;
  if (params.remediation) query.remediation = params.remediation;
  if (params.control) query.control = params.control;
  if (params.hide?.length) query.hide = params.hide.join(",");
  if (params.tab !== "open") query.tab = params.tab;
  return query;
}

/** Pagination query plus `page` when beyond the first page. */
function findingListQueryWithPage(
  params: FindingListParams,
): Record<string, string> {
  const query = findingListPaginationQuery(params);
  if (params.page > 1) query.page = String(params.page);
  return query;
}

export function findingDetailHref(
  projectId: string,
  findingId: string,
  params: FindingListParams,
): ProjectHref {
  const qs = new URLSearchParams(findingListQueryWithPage(params)).toString();
  const base = projectFindingPath(projectId, findingId);
  return qs ? `${base}?${qs}` : base;
}

export function findingQueuePosition(
  orderedIds: readonly string[],
  currentId: string,
): {
  index: number;
  total: number;
  prevId: string | null;
  nextId: string | null;
} {
  const index = orderedIds.indexOf(currentId);
  if (index === -1) {
    return {
      index: -1,
      total: orderedIds.length,
      prevId: null,
      nextId: null,
    };
  }
  return {
    index,
    total: orderedIds.length,
    prevId: index > 0 ? orderedIds[index - 1]! : null,
    nextId: index < orderedIds.length - 1 ? orderedIds[index + 1]! : null,
  };
}
