"use server";

import { z } from "zod";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import {
  listAlertsForProject,
  markAlertReadById,
  markAllProjectAlertsRead,
} from "@complyloop/db/repo/alerts";

import type { ActionState } from "@/core/actions/action-state";
import { parseForm, requiredField } from "@/core/actions/validate";

import { runAction } from "../action-state";
import { requireAlertAccess } from "../workspace/workspace";
import { withProjectTx } from "../workspace/workspace-write";
import { refresh } from "./shared";

const markAlertReadInput = z.object({
  alertId: requiredField("Unknown alert."),
});

export async function markAlertReadAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { alertId } = parseForm(markAlertReadInput, formData);

    const { project } = await requireAlertAccess(alertId, "project.remediate");

    const marked = await withProjectTx(
      project.id,
      "project.remediate",
      ({ tx }) => markAlertReadById(tx, alertId),
    );
    if (!marked) throw new PublicError("Unknown alert.");
    refresh("/projects/[projectId]/dashboard");
    return "Alert marked as read.";
  });
}

const markAllAlertsReadInput = z.object({
  projectId: requiredField("Unknown project."),
});

export async function markAllAlertsReadAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    const { projectId } = parseForm(markAllAlertsReadInput, formData);
    // Read inside the lock so the unread set cannot change between the check and the mark.
    const count = await withProjectTx(
      projectId,
      "project.remediate",
      async ({ tx, project }) =>
        markAllProjectAlertsRead(
          tx,
          await listAlertsForProject(tx, project.id),
        ),
    );
    refresh("/projects/[projectId]/dashboard");
    return count === 0
      ? "No unread alerts."
      : `${count} alert${count === 1 ? "" : "s"} marked as read.`;
  });
}
