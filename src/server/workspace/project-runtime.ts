import "server-only";

import { cache } from "react";

import type {
  Alert,
  Assessment,
  EvidenceRecord,
  Finding,
  Remediation,
  Requirement,
} from "@complyloop/analysis-core/contract/entities";
import type { FindingStatus } from "@complyloop/analysis-core/contract/statuses";
import { getDrizzle } from "@complyloop/db/postgres";
import {
  listEvidencePageForProject,
  WORKSPACE_EVIDENCE_LIMIT,
} from "@complyloop/db/repo/evidence";
import { FINDINGS_LIST_LOAD_LIMIT } from "@complyloop/db/repo/findings";
import { loadProjectRuntime } from "@complyloop/db/workspace-load";

export interface ProjectRuntime {
  requirements: Requirement[];
  assessments: Assessment[];
  findings: Finding[];
  remediations: Remediation[];
  alerts: Alert[];
  evidence: EvidenceRecord[];
}

/**
 * Memoized per request. Status-scoped loads are capped at `FINDINGS_LIST_LOAD_LIMIT`, severity-first;
 * omit `findingStatuses` for full history (writes, exports).
 */
export const getProjectRuntime = cache(
  async (
    projectId: string,
    options?: {
      includeEvidence?: boolean;
      findingStatuses?: readonly FindingStatus[];
      findingControlIds?: readonly string[];
      findingsLimit?: number;
      includeRemediations?: boolean;
      includeAlerts?: boolean;
    },
  ): Promise<ProjectRuntime> => {
    const drizzle = await getDrizzle();
    const [runtime, evidenceNewestFirst] = await Promise.all([
      loadProjectRuntime(drizzle, projectId, {
        findingStatuses: options?.findingStatuses,
        findingControlIds: options?.findingControlIds,
        findingsLimit:
          options?.findingsLimit ??
          (options?.findingStatuses ? FINDINGS_LIST_LOAD_LIMIT : undefined),
        includeRemediations: options?.includeRemediations,
        includeAlerts: options?.includeAlerts,
      }),
      options?.includeEvidence === false
        ? []
        : listEvidencePageForProject(
            drizzle,
            projectId,
            1,
            WORKSPACE_EVIDENCE_LIMIT,
          ),
    ]);
    return {
      ...runtime,
      evidence: [...evidenceNewestFirst].reverse(),
    };
  },
);
