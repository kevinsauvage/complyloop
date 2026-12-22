"use server";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { insertEvidence } from "@complyloop/db/repo/evidence";
import {
  getRemediationByFindingId,
  upsertRemediations,
} from "@complyloop/db/repo/remediations";

import type { ActionState } from "@/core/actions/action-state";
import { parseEntityId } from "@/core/actions/validate";
import { advanceRemediation } from "@/core/requirements/remediation-lifecycle";

import { runAction } from "../action-state";
import { patchCandidateFromEvidence } from "../assessment/ai-fix";
import {
  remediationEvidenceDetail,
  remediationEvidenceSummary,
} from "../assessment/remediation-evidence";
import { getSession } from "../auth-session";
import { createProjectPullRequest } from "../github/github-connector";
import { reportError } from "../observability";
import { assertPrRateLimit } from "../rate-limit";
import { listEvidenceForFindingScoped } from "../reporting/evidence-queries";
import { controlById } from "../workspace/control";
import {
  requireFinding,
  requireProjectAccess,
  requireRemediationForFinding,
} from "../workspace/workspace";
import { withProjectTx } from "../workspace/workspace-write";
import { COMPLIANCE_LOOP_ROUTES } from "./refresh-routes";
import { refresh } from "./shared";

export type CreatePrFormState = ActionState & {
  prUrl: string | null;
};

export async function createPullRequestAction(
  findingIdRaw: string,
  previous: CreatePrFormState,
  formData: FormData,
): Promise<CreatePrFormState> {
  void previous;
  void formData;
  let prUrl: string | null = null;
  const state = await runAction(async () => {
    const findingId = parseEntityId(findingIdRaw);
    const finding = await requireFinding(findingId);
    const project = await requireProjectAccess(
      finding.projectId,
      "project.remediate",
    );
    const control = controlById(finding.controlId);
    const remediation = await requireRemediationForFinding(findingId);
    if (
      finding.status !== "open" ||
      (remediation.status !== "suggested" && remediation.status !== "approved")
    ) {
      throw new PublicError(
        "This finding no longer needs a pull request: it is closed, or its fix is already marked as implemented.",
      );
    }
    // Force-pushes and PR calls are irreversible: throttle before any GitHub I/O.
    const sessionUserId = (await getSession())?.user?.id;
    if (sessionUserId) await assertPrRateLimit(sessionUserId);
    if (!project.github?.fullName) {
      throw new PublicError(
        "Connect a GitHub repository before creating a draft pull request.",
      );
    }

    const evidence = await listEvidenceForFindingScoped(findingId);
    const candidate = patchCandidateFromEvidence([...evidence].reverse());
    if (!candidate) {
      throw new PublicError(
        "Generate and review a ComplyLoop-verified patch before creating a draft pull request.",
      );
    }
    const result = await createProjectPullRequest(
      project,
      control,
      finding,
      remediation,
      candidate,
    );
    if (!result.prUrl) {
      throw new PublicError(result.message);
    }
    prUrl = result.prUrl;
    try {
      await withProjectTx(
        finding.projectId,
        "project.remediate",
        async (ctx) => {
          const liveRemediation = await getRemediationByFindingId(
            ctx.tx,
            findingId,
          );
          if (!liveRemediation) {
            throw new PublicError("No remediation for that finding.");
          }
          if (liveRemediation.status === "suggested") {
            await upsertRemediations(ctx.tx, [
              {
                ...advanceRemediation(liveRemediation, "approved"),
                approvalAction: "create_draft_pull_request",
              },
            ]);
            await insertEvidence(ctx.tx, {
              kind: "remediation_approved",
              summary: remediationEvidenceSummary("approved", finding),
              projectId: project.id,
              controlId: finding.controlId,
              findingId: finding.id,
              detail: remediationEvidenceDetail({
                approvalAction: "create_draft_pull_request",
                note: "Approved by creating a draft pull request",
              }),
              actor: ctx.actor,
            });
          }
          await insertEvidence(ctx.tx, {
            kind: "pull_request_prepared",
            summary: `Pull request prepared for ${finding.checkId}: ${result.prUrl}`,
            projectId: project.id,
            controlId: finding.controlId,
            findingId: finding.id,
            detail: {
              branch: result.branch,
              base: result.base,
              prUrl: result.prUrl,
              title: result.title,
            },
            actor: ctx.actor,
          });
        },
      );
    } catch (error) {
      // The draft PR already exists: surface its URL so a retry reuses it. Raw DB errors go to telemetry only.
      reportError(error, {
        code: "pull_request_evidence_write_failed",
        findingId,
      });
      throw new PublicError(
        `Draft pull request ${result.prUrl} was created on branch \`${result.branch}\` but the database write failed. Retry — the existing branch and PR will be reused.`,
      );
    }
    refresh(...COMPLIANCE_LOOP_ROUTES);
    return result.message;
  });
  return { ...state, prUrl };
}
