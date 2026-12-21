import "server-only";

import fs from "node:fs";

import { type Finding } from "@complyloop/analysis-core/contract/entities";
import { isSourceLocation } from "@complyloop/analysis-core/contract/location";
import { resolveInside } from "@complyloop/analysis-core/workspace-path";

import { advanceRemediation } from "@/core/requirements/remediation-lifecycle";

import { reportEvent, reportWarning } from "../observability";
import type { ProjectRows } from "../workspace/project-rows";
import { appendEvidence } from "../workspace/project-rows";
import {
  remediationEvidenceDetail,
  remediationEvidenceSummary,
} from "./remediation-evidence";

export interface ResolveVerifyScope {
  /** A resolve counts as fix-confirmed only when the finding's file was re-scanned. */
  scopedFileSet: Set<string> | null;
  sourcesUnchanged: boolean;
  rootPath: string;
  /** Then the source resolve is a merge artifact: only the runtime re-audit may verify. */
  runtimeOwnsCheck?: boolean;
  fileExists?: (filePath: string) => boolean;
}

function fileExistsInCheckout(rootPath: string, filePath: string): boolean {
  try {
    return fs.existsSync(resolveInside(rootPath, filePath));
  } catch {
    return false;
  }
}

/**
 * Any approved or implemented remediation: the proof (re-scanned file, no same-file sibling)
 * is the same however it was approved.
 */
export function verifyRemediationOnResolve(
  rows: ProjectRows,
  finding: Finding,
  assessmentId: string,
  scope: ResolveVerifyScope,
): void {
  if (!isSourceLocation(finding.location)) return;
  if (scope.runtimeOwnsCheck === true) {
    reportWarning("Skipping auto-verify: runtime authority owns this check", {
      code: "draft_pr_verify_runtime_owned",
      projectId: finding.projectId,
      findingId: finding.id,
      assessmentId,
      checkId: finding.checkId,
    });
    return;
  }
  const remediationIndex = rows.remediations.findIndex(
    (candidate) => candidate.findingId === finding.id,
  );
  const remediation = rows.remediations[remediationIndex];
  if (
    !remediation ||
    (remediation.status !== "approved" && remediation.status !== "implemented")
  ) {
    return;
  }

  // Only a re-scanned location confirms a fix; otherwise the resolve may be an identity mismatch.
  if (scope.sourcesUnchanged) {
    reportWarning(
      "Skipping auto-verify: sources unchanged, finding was not re-scanned",
      {
        code: "draft_pr_verify_scope_unproven",
        projectId: finding.projectId,
        findingId: finding.id,
        assessmentId,
      },
    );
    return;
  }
  if (
    scope.scopedFileSet !== null &&
    !scope.scopedFileSet.has(finding.location.filePath)
  ) {
    reportWarning(
      "Skipping auto-verify: finding file outside the re-scanned scope",
      {
        code: "draft_pr_verify_scope_unproven",
        projectId: finding.projectId,
        findingId: finding.id,
        assessmentId,
        filePath: finding.location.filePath,
      },
    );
    return;
  }

  // Positive proof, not absence: a deleted file or a reshaped snippet resolves without a fix.
  // `assessmentId` is write-once, so siblings are exactly rows created or re-detected this run.
  const filePath = finding.location.filePath;
  const exists = scope.fileExists
    ? scope.fileExists(filePath)
    : fileExistsInCheckout(scope.rootPath, filePath);
  if (!exists) {
    // Expected on any file move or delete: keep it in the logs, out of Issues.
    reportEvent("Skipping auto-verify: finding file no longer exists", {
      code: "draft_pr_verify_scope_unproven",
      projectId: finding.projectId,
      findingId: finding.id,
      assessmentId,
      filePath,
    });
    return;
  }
  const siblingPersists = rows.findings.some(
    (candidate) =>
      candidate.id !== finding.id &&
      candidate.controlId === finding.controlId &&
      candidate.status === "open" &&
      candidate.assessmentId === assessmentId &&
      isSourceLocation(candidate.location) &&
      candidate.location.filePath === filePath,
  );
  if (siblingPersists) {
    reportWarning(
      "Skipping auto-verify: same-file finding persists after re-scan",
      {
        code: "draft_pr_verify_scope_unproven",
        projectId: finding.projectId,
        findingId: finding.id,
        assessmentId,
        filePath,
      },
    );
    return;
  }

  const wasApproved = remediation.status === "approved";
  const implemented = wasApproved
    ? advanceRemediation(remediation, "implemented")
    : remediation;
  const verified = advanceRemediation(implemented, "verified");
  rows.remediations[remediationIndex] = verified;
  const detail = remediationEvidenceDetail({
    determination: "automated",
    method: "deterministic_reassessment",
    note: wasApproved
      ? "No longer detected by deterministic reassessment after approval"
      : "Verified by deterministic reassessment",
  });
  if (wasApproved) {
    appendEvidence(rows, {
      kind: "remediation_implemented",
      summary: remediationEvidenceSummary("implemented", finding),
      projectId: finding.projectId,
      controlId: finding.controlId,
      findingId: finding.id,
      assessmentId,
      detail,
    });
  }
  appendEvidence(rows, {
    kind: "remediation_verified",
    summary: remediationEvidenceSummary("verified", finding),
    projectId: finding.projectId,
    controlId: finding.controlId,
    findingId: finding.id,
    assessmentId,
    detail,
  });
}
