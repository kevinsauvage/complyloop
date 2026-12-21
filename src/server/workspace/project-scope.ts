import "server-only";

import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
import { presetById } from "@complyloop/analysis-core/catalog/registry";
import {
  type Finding,
  type Requirement,
} from "@complyloop/analysis-core/contract/entities";
import type {
  Control,
  Project,
} from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";

/** Live preset membership, so new rules apply without rewriting stored projects. */
export function scopedControlIds(
  project: Project,
): ReadonlySet<string> | undefined {
  const presetId = project.defaultPresetId;
  if (!presetId) return undefined;
  const preset = presetById(presetId);
  if (!preset) return undefined;
  return new Set(preset.controlIds);
}

export function controlsInScope(
  project: Project,
  catalog: readonly Control[] = shippedCatalog().controls,
): Control[] {
  const controlIds = scopedControlIds(project);
  if (!controlIds) return [...catalog];
  return catalog.filter((control) => controlIds.has(control.id));
}

export function assertAssessableCatalog(
  project: Project,
  catalog: readonly Control[] = shippedCatalog().controls,
): Control[] {
  const scoped = controlsInScope(project, catalog);
  if (scoped.length > 0) return scoped;
  throw new PublicError(
    catalog.length === 0
      ? "Compliance catalog is unavailable."
      : "No controls are in scope for this project. Check the assessment preset in Settings.",
  );
}

export function requirementsInScope(
  requirements: ReadonlyArray<Requirement>,
  project: Project,
): Requirement[] {
  const forProject = requirements.filter(
    (requirement) => requirement.projectId === project.id,
  );
  const controlIds = scopedControlIds(project);
  if (!controlIds) return forProject;
  return forProject.filter((requirement) =>
    controlIds.has(requirement.controlId),
  );
}

export function findingsInScope(
  findings: ReadonlyArray<Finding>,
  project: Project,
): Finding[] {
  const forProject = findings.filter(
    (finding) => finding.projectId === project.id,
  );
  const controlIds = scopedControlIds(project);
  if (!controlIds) return forProject;
  return forProject.filter((finding) => controlIds.has(finding.controlId));
}
