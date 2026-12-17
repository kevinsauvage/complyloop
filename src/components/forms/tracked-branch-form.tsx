import { Label } from "@/components/ui/label";
import { updateTrackedBranchAction } from "@/server/actions/tracked-branch";

import { nativeSelectClass } from "./form-classes";
import { StatefulActionForm } from "./stateful-action-form";

export function TrackedBranchForm({
  projectId,
  trackedBranch,
  defaultBranch,
  branches,
}: {
  projectId: string;
  trackedBranch?: string;
  defaultBranch: string;
  branches: string[];
}) {
  // The saved branch stays selectable even if GitHub did not list it.
  const options = new Set(
    trackedBranch ? [trackedBranch, ...branches] : branches,
  );
  options.delete(defaultBranch);
  return (
    <StatefulActionForm
      action={updateTrackedBranchAction}
      submitLabel="Save tracked branch"
      pendingLabel="Saving…"
      variant="default"
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="trackedBranch">Tracked branch</Label>
        <select
          id="trackedBranch"
          name="trackedBranch"
          className={nativeSelectClass}
          defaultValue={
            trackedBranch === defaultBranch ? "" : (trackedBranch ?? "")
          }
          aria-describedby="trackedBranch-hint"
        >
          <option value="">{defaultBranch} (default)</option>
          {[...options].map((branch) => (
            <option key={branch} value={branch}>
              {branch}
            </option>
          ))}
        </select>
        <p id="trackedBranch-hint" className="text-xs text-muted-foreground">
          ComplyLoop scans this branch. The Live site URL must show its latest
          commit: for {defaultBranch}, your production site; for another branch
          (for example <code className="font-mono">develop</code>), the address
          that branch deploys to.
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        Will apply to future assessments only.
      </p>
    </StatefulActionForm>
  );
}
