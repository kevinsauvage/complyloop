import "server-only";

import type {
  EvidenceRecord,
  Finding,
  Remediation,
  Requirement,
} from "@complyloop/analysis-core/contract/entities";
import {
  projectScopedSlice,
  type ProjectSlice,
} from "@complyloop/db/repo/apply";
import { newEvidenceRecord } from "@complyloop/db/repo/mappers";

export type ProjectRows = Omit<ProjectSlice, "alerts"> & {
  evidence: EvidenceRecord[];
};

export function cloneProjectRows(
  findings: ReadonlyArray<Finding>,
  remediations: ReadonlyArray<Remediation>,
  requirements: ReadonlyArray<Requirement>,
  projectId: string,
): ProjectRows {
  const slice = structuredClone(
    projectScopedSlice(
      { findings, remediations, requirements, alerts: [] },
      projectId,
    ),
  );
  return {
    findings: slice.findings,
    remediations: slice.remediations,
    requirements: slice.requirements,
    evidence: [],
  };
}

export function appendEvidence(
  target: { evidence?: EvidenceRecord[] },
  entry: Omit<EvidenceRecord, "id" | "at">,
): EvidenceRecord {
  const record = newEvidenceRecord(entry);
  if (target.evidence) {
    target.evidence.push(record);
  } else {
    target.evidence = [record];
  }
  return record;
}

/** System rows keep `actor` unset (read as "System"). */
export function stampEvidenceActor(
  records: readonly EvidenceRecord[] | undefined,
  actor: string | null | undefined,
): void {
  if (!actor) return;
  for (const record of records ?? []) record.actor ??= actor;
}
