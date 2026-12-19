import type { CheckId } from "../../check-registry.ts";

/** Probe id for the dedicated axe pass over experimental rules. */
export const FORCED_AXE_PROBE_ID = "axe-forced-rules";

/** Probes that emit several checks; every other probe emits the check of its own id. */
const PROBE_CHECKS: Readonly<Record<string, readonly CheckId[]>> = {
  focus: [
    "focus-visible",
    "focus-not-obscured",
    "keyboard-trap",
    "focus-removed",
  ],
  "table-header-orientation": ["table-headers"],
  "dialog-focus": ["dialog-keyboard", "keyboard-trap"],
  "widget-keyboard": ["tabs-keyboard", "disclosure-keyboard", "menu-keyboard"],
  "form-error-submit": ["form-error-association"],
  [FORCED_AXE_PROBE_ID]: [
    "no-orientation-lock",
    "table-headers",
    "table-caption",
  ],
};

/** Checks that could not be measured because their probe failed. */
export function checkIdsForFailedProbes(
  probeIds: Iterable<string>,
): Set<string> {
  const checkIds = new Set<string>();
  for (const probeId of probeIds) {
    for (const checkId of PROBE_CHECKS[probeId] ?? [probeId]) {
      checkIds.add(checkId);
    }
  }
  return checkIds;
}
