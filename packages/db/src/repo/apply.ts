import type {
  Alert,
  Assessment,
  EvidenceRecord,
  Finding,
  Remediation,
  Requirement,
} from "@complyloop/analysis-core/contract/entities";

import type { DrizzleDb } from "../postgres.ts";
import { upsertAlerts } from "./alerts.ts";
import { insertAssessment } from "./assessments.ts";
import { insertEvidenceRecords } from "./evidence.ts";
import { upsertFindings } from "./findings.ts";
import { upsertRemediations } from "./remediations.ts";
import { upsertRequirements } from "./requirements.ts";

export interface ProjectSlice {
  findings: Finding[];
  remediations: Remediation[];
  requirements: Requirement[];
  alerts: Alert[];
}

export interface AssessmentApplyPayload {
  assessment: Assessment;
  findings: Finding[];
  remediations: Remediation[];
  requirements: Requirement[];
  alerts: Alert[];
  evidence: EvidenceRecord[];
}

export interface ApplyAssessmentPayloadOptions {
  /** Loaded under the project write lock, so it is current: used only to skip unchanged writes. */
  baseline: ProjectSlice;
}

export function projectScopedSlice(
  input: {
    findings: ReadonlyArray<Finding>;
    remediations: ReadonlyArray<Remediation>;
    requirements: ReadonlyArray<Requirement>;
    alerts?: ReadonlyArray<Alert>;
  },
  projectId: string,
): ProjectSlice {
  const findings = input.findings.filter(
    (item) => item.projectId === projectId,
  );
  const findingIds = new Set(findings.map((item) => item.id));
  return {
    findings,
    remediations: input.remediations.filter((item) =>
      findingIds.has(item.findingId),
    ),
    requirements: input.requirements.filter(
      (item) => item.projectId === projectId,
    ),
    alerts: (input.alerts ?? []).filter((item) => item.projectId === projectId),
  };
}

function equalIgnoringUpdatedAt(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    return a.every((value, index) => equalIgnoringUpdatedAt(value, b[index]));
  }
  const aEntries = Object.entries(a).filter(([key]) => key !== "updatedAt");
  const bEntries = Object.entries(b).filter(([key]) => key !== "updatedAt");
  if (aEntries.length !== bEntries.length) return false;
  for (const [key, value] of aEntries) {
    const other = bEntries.find(([otherKey]) => otherKey === key);
    if (!other || !equalIgnoringUpdatedAt(value, other[1])) return false;
  }
  return true;
}

/** Unchanged rows are skipped so a re-apply does not churn `updatedAt`. */
function changedRowsSince<T extends { id: string }>(
  baseline: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
): T[] {
  if (next.length === 0) return [];
  if (baseline.length === 0) return [...next];
  const baselineById = new Map(baseline.map((item) => [item.id, item]));
  return next.filter((item) => {
    const prior = baselineById.get(item.id);
    return !prior || !equalIgnoringUpdatedAt(prior, item);
  });
}

export async function applyAssessmentPayload(
  tx: DrizzleDb,
  payload: AssessmentApplyPayload,
  options: ApplyAssessmentPayloadOptions,
): Promise<void> {
  const { baseline } = options;
  await insertAssessment(tx, payload.assessment);
  await upsertFindings(
    tx,
    changedRowsSince(baseline.findings, payload.findings),
  );
  await upsertRemediations(
    tx,
    changedRowsSince(baseline.remediations, payload.remediations),
  );
  await upsertRequirements(
    tx,
    changedRowsSince(baseline.requirements, payload.requirements),
  );
  await upsertAlerts(tx, payload.alerts);
  await insertEvidenceRecords(tx, payload.evidence);
}
