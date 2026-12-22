import type { Route } from "next";

/** Always under `/projects/[projectId]`; there is no bare `/dashboard`. */
export const PROJECT_TABS = [
  "dashboard",
  "requirements",
  "findings",
  "assessments",
  "evidence",
  "settings",
] as const;

export type ProjectTab = (typeof PROJECT_TABS)[number];

export type ProjectPath = `/projects/${string}/${ProjectTab}`;
export type ProjectFindingPath = `/projects/${string}/findings/${string}`;
export type ProjectEvidenceReportPath =
  | `/projects/${string}/evidence/report`
  | `/projects/${string}/evidence/report/html`;
export type ProjectEvidenceExportPath = `/projects/${string}/evidence/export`;

type ProjectBase =
  | ProjectPath
  | ProjectFindingPath
  | ProjectEvidenceReportPath
  | ProjectEvidenceExportPath;

/** Template literals, so `typedRoutes` checks them without `as Route` casts. */
export type ProjectHref =
  ProjectBase | `${ProjectBase}?${string}` | `${ProjectBase}#${string}`;

export type AppHref = Route | ProjectHref | `${Route | ProjectHref}?${string}`;

export function assessmentRunPath(projectId: string, jobId: string) {
  return `/projects/${projectId}/assessments/${jobId}` as const;
}

export function projectPath(projectId: string, tab: ProjectTab): ProjectPath {
  return `/projects/${projectId}/${tab}`;
}

export function projectFindingPath(
  projectId: string,
  findingId: string,
): ProjectFindingPath {
  return `/projects/${projectId}/findings/${findingId}`;
}

export function projectEvidenceReportPath(
  projectId: string,
  format: "markdown" | "html",
): ProjectEvidenceReportPath {
  return format === "html"
    ? `/projects/${projectId}/evidence/report/html`
    : `/projects/${projectId}/evidence/report`;
}

export function projectEvidenceExportPath(
  projectId: string,
): ProjectEvidenceExportPath {
  return `/projects/${projectId}/evidence/export`;
}

/** Names the org: the project shown may belong to another org than the active one. */
export function orgAiSettingsPath(orgId: string): `/org?${string}` {
  return `/org?org=${encodeURIComponent(orgId)}#ai`;
}
