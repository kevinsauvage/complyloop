"use server";

import type {
  Finding,
  Remediation,
} from "@complyloop/analysis-core/contract/entities";
import { formatLocationRef } from "@complyloop/analysis-core/contract/location";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { insertEvidence } from "@complyloop/db/repo/evidence";
import { getFindingById, upsertFindings } from "@complyloop/db/repo/findings";
import {
  getRemediationByFindingId,
  upsertRemediations,
} from "@complyloop/db/repo/remediations";

import { generateAiExplanation } from "@/ai/explainer";
import { generateAiRemediation } from "@/ai/remediation";
import type { ActionState } from "@/core/actions/action-state";
import { parseEntityId } from "@/core/actions/validate";
import { refreshSuggestion } from "@/core/requirements/remediation-lifecycle";

import { runAction } from "../action-state";
import { prepareAiCallForOrg, prepareOrgOwnAiCall } from "../ai/ai-config";
import { getSession } from "../auth-session";
import { reportError } from "../observability";
import { assertAiOrgRateLimit, assertAiRateLimit } from "../rate-limit";
import { controlById } from "../workspace/control";
import {
  requireFinding,
  requireProjectAccess,
  requireRemediationForFinding,
} from "../workspace/workspace";
import { withProjectTx } from "../workspace/workspace-write";
import { COMPLIANCE_LOOP_ROUTES } from "./refresh-routes";
import { refresh } from "./shared";

/**
 * The AI call runs before the project lock: holding it across LLM latency blocks every writer.
 * Needs remediate, not view, or a viewer could spend AI credits.
 */
async function prepareFindingAiCall(findingIdRaw: string) {
  const findingId = parseEntityId(findingIdRaw);
  const previewFinding = await requireFinding(findingId);
  const project = await requireProjectAccess(
    previewFinding.projectId,
    "project.remediate",
  );
  const sessionUserId = (await getSession())?.user?.id;
  if (sessionUserId) await assertAiRateLimit(sessionUserId);
  await assertAiOrgRateLimit(project.orgId);
  return {
    findingId,
    previewFinding,
    project,
    control: controlById(previewFinding.controlId),
  };
}

function assertRefinable<R extends Pick<Remediation, "status">>(
  finding: Pick<Finding, "status">,
  remediation: R | undefined,
): asserts remediation is R {
  if (finding.status !== "open") {
    throw new PublicError(
      "AI remediation is only available for open findings.",
    );
  }
  if (
    !remediation ||
    (remediation.status !== "detected" && remediation.status !== "suggested")
  ) {
    throw new PublicError(
      "AI remediation can only refine suggestions before approval.",
    );
  }
}

function prepareFindingConfig(orgId: string, finding: Finding) {
  return finding.analyzerId === "human-review"
    ? prepareOrgOwnAiCall(orgId)
    : prepareAiCallForOrg(orgId);
}

export async function generateAiExplanationAction(
  findingIdRaw: string,
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  void _previous;
  void _formData;
  return runAction(async () => {
    const { findingId, previewFinding, project, control } =
      await prepareFindingAiCall(findingIdRaw);
    const config = await prepareFindingConfig(project.orgId, previewFinding);

    const explanation = await generateAiExplanation(
      previewFinding,
      control,
      config,
      { onError: reportError },
    );
    if (!explanation) {
      throw new PublicError(
        "AI explanation unavailable. Try again, or check this organization's AI settings under Organization → AI.",
      );
    }
    await withProjectTx(
      previewFinding.projectId,
      "project.remediate",
      async (ctx) => {
        const finding = await getFindingById(ctx.tx, findingId);
        if (!finding) throw new PublicError("Unknown finding.");
        // Persist onto the live row. Cap growth: every append rewrites the whole finding row.
        const explanations = [...finding.explanations, explanation];
        await upsertFindings(ctx.tx, [
          {
            ...finding,
            explanations:
              explanations.length > 6
                ? [explanations[0]!, ...explanations.slice(-5)]
                : explanations,
          },
        ]);
      },
    );
    refresh(...COMPLIANCE_LOOP_ROUTES);
    return "AI explanation added.";
  });
}

export async function generateAiRemediationAction(
  findingIdRaw: string,
  _previous: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  void _previous;
  void _formData;
  return runAction(async () => {
    const { findingId, previewFinding, project, control } =
      await prepareFindingAiCall(findingIdRaw);
    assertRefinable(
      previewFinding,
      await requireRemediationForFinding(findingId),
    );

    const config = await prepareFindingConfig(project.orgId, previewFinding);
    const result = await generateAiRemediation(
      previewFinding,
      control,
      config,
      { onError: reportError },
    );
    if (!result) {
      throw new PublicError(
        "AI remediation unavailable. Try again, or check this organization's AI settings under Organization → AI.",
      );
    }

    await withProjectTx(
      previewFinding.projectId,
      "project.remediate",
      async (ctx) => {
        const finding = await getFindingById(ctx.tx, findingId);
        if (!finding) throw new PublicError("Unknown finding.");
        // The verdict came from preview data outside the lock: re-validate the live row.
        const remediation = await getRemediationByFindingId(ctx.tx, findingId);
        assertRefinable(finding, remediation);

        if (
          result.attributeValue &&
          finding.fix?.kind === "insert_attribute" &&
          finding.fix.editable
        ) {
          await upsertFindings(ctx.tx, [
            {
              ...finding,
              fix: { ...finding.fix, value: result.attributeValue },
            },
          ]);
        }

        await upsertRemediations(ctx.tx, [
          refreshSuggestion(remediation, result.suggestion),
        ]);

        await insertEvidence(ctx.tx, {
          kind: "ai_remediation_suggested",
          summary: `AI remediation suggested for ${finding.checkId} at ${formatLocationRef(finding.location)}`,
          projectId: finding.projectId,
          controlId: finding.controlId,
          findingId: finding.id,
          detail: {
            provenance: "ai",
            model: result.suggestion.model,
            confidence: result.suggestion.confidence,
            description: result.suggestion.description,
            // `assessmentId` is write-once, so the suggestion-time location is the staleness anchor.
            locationRef: formatLocationRef(finding.location),
          },
          actor: ctx.actor,
        });
      },
    );
    refresh(...COMPLIANCE_LOOP_ROUTES);
    return "AI remediation suggestion saved.";
  });
}
