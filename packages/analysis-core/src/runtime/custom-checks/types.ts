import type { CheckId } from "../../check-registry.ts";

export interface CustomViolationNode {
  html: string;
  target: string[];
  elementLabel?: string;
  failureSummary?: string;
}

export interface CustomViolation {
  id: CheckId;
  impact: "critical" | "serious" | "moderate" | "minor";
  description: string;
  help: string;
  nodes: CustomViolationNode[];
  /** Probe coverage note, not a defect: lands as `needs_review`, never a pass or a failure. */
  advisory?: boolean;
}

/** `untested`: part of the page was not exercised, so finding nothing proves nothing. */
export interface PartialResult {
  violation: CustomViolation | null;
  untested: boolean;
}

export const CUSTOM_PROBE_CHECK_IDS = [
  "accessible-auth-enhanced",
  "captcha-alternative",
  "css-off-understandable",
  "dialog-keyboard",
  "dir-value",
  "disclosure-keyboard",
  "error-prevention",
  "focus-not-obscured",
  "focus-removed",
  "focus-visible",
  "form-error-association",
  "hover-content",
  "keyboard-trap",
  "layout-table-linearization",
  "live-region-updates",
  "media-identification",
  "media-keyboard",
  "menu-keyboard",
  "non-text-contrast",
  "reduced-motion",
  "reflow",
  "supplementary-content-keyboard",
  "table-headers",
  "tabs-keyboard",
  "vertical-reflow",
  "target-size-enhanced",
  "text-spacing-runtime",
  "css-animation",
  "css-color-background",
  "css-hover-reveal",
  "fake-list",
  "format-hint",
  "label-position",
  "lang-mismatch",
  "lang-parts-mismatch",
  "orientation-content",
  "required-field-marker",
  "table-header-cells",
  "text-zoom",
] as const satisfies readonly CheckId[];
