import type { CheckId } from "../../check-registry.ts";
import { htmlValidateMappedCheckIds } from "../html-validate-map.ts";

export const FORCED_AXE_PROBE_ID = "axe-forced-rules";
export const HTML_VALIDATE_PROBE_ID = "html-validate";
export const LINK_CHECK_PROBE_ID = "link-check";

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
  [HTML_VALIDATE_PROBE_ID]: htmlValidateMappedCheckIds(),
  [LINK_CHECK_PROBE_ID]: ["broken-link", "sitemap-links"],
};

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
