import type { Finding } from "@complyloop/analysis-core/contract/entities";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import { getFindingById } from "@complyloop/db/repo/findings";

import type { ActionState } from "@/core/actions/action-state";
import { parseEntityId } from "@/core/actions/validate";
import type { Permission } from "@/core/rbac";

import { runAction } from "../action-state";
import { requireFinding, requireRequirement } from "../workspace/workspace";
import { type ProjectTx, withProjectTx } from "../workspace/workspace-write";
import { COMPLIANCE_LOOP_ROUTES } from "./refresh-routes";
import { refresh } from "./shared";

export type FindingTx = ProjectTx & {
  finding: Finding;
  preview: Finding;
};

/** The ids pin the project, so bulk actions never need a cookie or form field. */
export async function projectIdForFinding(findingId: string): Promise<string> {
  return (await requireFinding(findingId)).projectId;
}

export async function projectIdForRequirement(
  requirementId: string,
): Promise<string> {
  return (await requireRequirement(requirementId)).projectId;
}

/** Parse id → resolve project → project lock + transaction → re-read under the lock → revalidate. */
export function runFindingAction(
  findingIdRaw: string,
  permission: Permission,
  fn: (ctx: FindingTx) => Promise<void>,
  message: string,
  routes: readonly string[] = COMPLIANCE_LOOP_ROUTES,
): Promise<ActionState> {
  return runAction(async () => {
    const findingId = parseEntityId(findingIdRaw);
    // Lock-free preview only to resolve the project; everything mutated is re-read under the lock.
    const preview = await requireFinding(findingId);
    await withProjectTx(preview.projectId, permission, async (ctx) => {
      const finding = await getFindingById(ctx.tx, findingId);
      if (!finding) throw new PublicError("Unknown finding.");
      await fn({ ...ctx, finding, preview });
    });
    refresh(...routes);
    return message;
  });
}

export function runProjectAction(
  resolveProjectId: () => Promise<string>,
  permission: Permission,
  fn: (ctx: ProjectTx) => Promise<void>,
  message: string,
  routes: readonly string[] = COMPLIANCE_LOOP_ROUTES,
): Promise<ActionState> {
  return runAction(async () => {
    const projectId = await resolveProjectId();
    await withProjectTx(projectId, permission, fn);
    refresh(...routes);
    return message;
  });
}
