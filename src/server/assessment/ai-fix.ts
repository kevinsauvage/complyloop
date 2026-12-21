import "server-only";

import fs from "node:fs";

import {
  type EvidenceRecord,
  type Finding,
} from "@complyloop/analysis-core/contract/entities";
import { formatLocationRef } from "@complyloop/analysis-core/contract/location";
import type {
  Control,
  Project,
} from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { applyFix, describeFix } from "@complyloop/analysis-core/fixes";
import { scanChangedFiles } from "@complyloop/analysis-core/scan";
import { resolveInside } from "@complyloop/analysis-core/workspace-path";
import type { DrizzleDb } from "@complyloop/db/postgres";
import {
  insertEvidence,
  listEvidenceForFinding,
} from "@complyloop/db/repo/evidence";
import {
  getRemediationByFindingId,
  upsertRemediations,
} from "@complyloop/db/repo/remediations";

import { AI_PATCH_UNAVAILABLE_MESSAGE, type AiCallOnError } from "@/ai/ai-call";
import type { AiConfig } from "@/ai/ai-config";
import { proposeFixEdits } from "@/ai/patch";
import {
  assertSourceLocatedFinding,
  boundFileEdit,
  generatePatchCandidate,
  type GeneratePatchCandidateOptions,
  type PatchCandidate,
  patchCandidateFromDetail,
  patchCandidateToDetail,
  type ProposedFixEdits,
} from "@/ai/verified-fix";
import {
  hasSafeDeterministicFix,
  refreshSuggestion,
} from "@/core/requirements/remediation-lifecycle";

import { reportError, reportWarning } from "../observability";
import { redactSecrets } from "../redact";
import { locateFindingInProject, mergeFix } from "./assessment-findings";
import { withProjectFileWorkspace } from "./single-file-source";

export type PatchUiState =
  { status: "idle" } | { status: "ready"; candidate: PatchCandidate };

export interface RunAiFixOnCheckoutOptions {
  propose?: GeneratePatchCandidateOptions["propose"];
  scan?: GeneratePatchCandidateOptions["scan"];
  aiConfig?: AiConfig | null;
  onError?: AiCallOnError;
}

function deterministicProposal(
  rootPath: string,
  finding: Finding,
): ProposedFixEdits | null {
  if (!finding.fix || finding.location.kind !== "source") return null;
  if (finding.fix.kind === "insert_attribute" && finding.fix.editable) {
    return null;
  }
  const match = locateFindingInProject(rootPath, finding);
  const fix = match?.fix ? mergeFix(finding.fix, match.fix) : null;
  if (!fix || match?.location.kind !== "source") return null;
  const path = match.location.filePath;
  const original = fs.readFileSync(resolveInside(rootPath, path), "utf8");
  const updated = applyFix(original, fix);
  return {
    description: describeFix(fix),
    provenance: "deterministic",
    // Only the changed window: this lands in append-only evidence.
    edits: [boundFileEdit(path, original, updated)],
  };
}

export async function runAiFixOnCheckout(
  rootPath: string,
  finding: Finding,
  control: Control,
  options: RunAiFixOnCheckoutOptions = {},
): Promise<PatchCandidate> {
  assertSourceLocatedFinding(finding);
  const filePath = finding.location.filePath;
  const deterministic = deterministicProposal(rootPath, finding);
  if (hasSafeDeterministicFix(finding) && deterministic === null) {
    throw new PublicError(
      "The deterministic fix could not be re-located. Re-run the assessment and try again.",
    );
  }
  const onError: AiCallOnError = options.onError ?? reportError;
  const propose =
    deterministic !== null
      ? async () => deterministic
      : (options.propose ??
        (async () =>
          proposeFixEdits({
            finding,
            control,
            config: options.aiConfig ?? null,
            onError,
            fileContents: {
              [filePath]: redactSecrets(
                fs.readFileSync(resolveInside(rootPath, filePath), "utf8"),
              ),
            },
          })));

  if (
    deterministic === null &&
    options.propose === undefined &&
    options.aiConfig == null
  ) {
    throw new PublicError(AI_PATCH_UNAVAILABLE_MESSAGE);
  }

  return generatePatchCandidate({
    rootPath,
    finding,
    propose,
    scan:
      options.scan ??
      ((relativePaths) => scanChangedFiles(rootPath, relativePaths).findings),
  });
}

export async function generatePatchCandidateForFinding(
  project: Project,
  finding: Finding,
  control: Control,
  options: {
    aiConfig: AiConfig | null;
    onError?: AiCallOnError;
  },
): Promise<PatchCandidate> {
  assertSourceLocatedFinding(finding);
  return withProjectFileWorkspace(
    project,
    finding.location.filePath,
    (rootPath) =>
      runAiFixOnCheckout(rootPath, finding, control, {
        aiConfig: options.aiConfig,
        ...(options.onError ? { onError: options.onError } : {}),
      }),
  );
}

export function patchCandidateFromEvidence(
  evidence: ReadonlyArray<Pick<EvidenceRecord, "kind" | "summary" | "detail">>,
): PatchCandidate | null {
  for (let index = evidence.length - 1; index >= 0; index -= 1) {
    const record = evidence[index];
    if (!record) continue;
    if (record.kind === "ai_patch_ready") {
      return patchCandidateFromDetail(record.detail);
    }
  }
  return null;
}

export function pullRequestUrlFromEvidence(
  evidence: ReadonlyArray<Pick<EvidenceRecord, "kind" | "detail">>,
): string | null {
  for (let index = evidence.length - 1; index >= 0; index -= 1) {
    const record = evidence[index];
    if (record?.kind !== "pull_request_prepared") continue;
    const prUrl = record.detail?.prUrl;
    if (typeof prUrl === "string" && prUrl.length > 0) {
      return prUrl;
    }
  }
  return null;
}

export function latestPatchState(
  evidence: ReadonlyArray<Pick<EvidenceRecord, "kind" | "summary" | "detail">>,
): PatchUiState {
  const candidate = patchCandidateFromEvidence(evidence);
  return candidate ? { status: "ready", candidate } : { status: "idle" };
}

function snippetFromCandidate(candidate: PatchCandidate): string {
  return (candidate.edits[0]?.newText ?? candidate.description).slice(0, 500);
}

export async function persistPatchCandidate(
  tx: DrizzleDb,
  finding: Finding,
  candidate: PatchCandidate,
  actor: string | undefined,
): Promise<void> {
  const location = formatLocationRef(finding.location);
  // Append-only: a credential in the stored diff could never be removed, and redacting it would corrupt
  // the patch the PR flow replays, so refuse instead.
  const storedCandidate: PatchCandidate = {
    ...candidate,
    edits: candidate.edits.map((edit) => {
      const oldText = redactSecrets(edit.oldText);
      const newText = redactSecrets(edit.newText);
      if (oldText !== edit.oldText || newText !== edit.newText) {
        reportWarning("Refusing to store a patch containing credential text", {
          code: "ai_patch_secret_refused",
          projectId: finding.projectId,
          findingId: finding.id,
          path: edit.path,
        });
        throw new PublicError(
          "The suggested patch touches text that looks like a credential, so it was not stored. Apply the fix manually from the developer handoff.",
        );
      }
      return { path: edit.path, oldText, newText };
    }),
  };
  const detail = {
    ...patchCandidateToDetail(storedCandidate),
    locationRef: location,
  };
  // Append-only: skip identical candidates instead of stacking duplicate rows.
  const existingEvidence = await listEvidenceForFinding(tx, finding.id);
  const duplicate = existingEvidence.some(
    (row) =>
      row.kind === "ai_patch_ready" &&
      row.findingId === finding.id &&
      JSON.stringify(row.detail) === JSON.stringify(detail),
  );
  if (!duplicate) {
    await insertEvidence(tx, {
      kind: "ai_patch_ready",
      summary: `Patch ready for ${finding.checkId} at ${location} (deterministic check passed).`,
      projectId: finding.projectId,
      controlId: finding.controlId,
      findingId: finding.id,
      detail,
      actor,
    });
  }
  const remediation = await getRemediationByFindingId(tx, finding.id);
  if (!remediation) {
    throw new PublicError("No remediation for that finding.");
  }
  const suggestion = {
    description: candidate.description,
    proposedSnippet: snippetFromCandidate(storedCandidate),
    provenance: candidate.provenance,
    ...(candidate.provenance === "ai"
      ? {
          confidence: "medium" as const,
          model: candidate.model,
          generatedAt: new Date().toISOString(),
        }
      : {}),
  };
  if (remediation.status !== "detected" && remediation.status !== "suggested") {
    // The remediation advanced meanwhile: applying onto a moved-forward state would be unsound.
    reportWarning(
      "AI patch ready but remediation already advanced; suggestion not persisted.",
      {
        code: "ai_patch_skipped_status",
        findingId: finding.id,
        status: remediation.status,
      },
    );
    return;
  }
  await upsertRemediations(tx, [refreshSuggestion(remediation, suggestion)]);
}
