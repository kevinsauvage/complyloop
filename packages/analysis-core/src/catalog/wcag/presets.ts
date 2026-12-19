import { catalogControlIds } from "../catalog.ts";
import type { FrameworkPreset } from "../registry.ts";
import { rgaaControls } from "../rgaa/controls.ts";
import { rgaaPresets } from "../rgaa/presets.ts";
import { wcagFramework } from "./controls";

/** AAA criteria: every A and AA criterion must stay in the AA target. */
const WCAG_AAA_IDS = new Set(
  catalogControlIds([
    "ctl-focus-not-obscured-enhanced",
    "ctl-focus-appearance",
    "ctl-accessible-auth-enhanced",
    "ctl-color-contrast-enhanced",
    "ctl-target-size-enhanced",
    "ctl-reduced-motion",
  ]),
);

/**
 * Manual / twin / site-level controls that stay on Full WCAG only.
 * New catalog rows default into AA + extra until listed here or in extra-only.
 */
const WCAG_FULL_ONLY_IDS = new Set(
  catalogControlIds([
    "ctl-link-destination",
    "ctl-dialog-keyboard",
    "ctl-tabs-keyboard",
    "ctl-disclosure-keyboard",
    "ctl-menu-keyboard",
    "ctl-landmark-unique",
    "ctl-live-region-updates",
    "ctl-captcha-alt",
    "ctl-image-description-relevant",
    "ctl-transcript-relevant",
    "ctl-table-summary-relevant",
    "ctl-layout-table-linearization",
    "ctl-table-title-relevant",
    "ctl-script-alternative-relevant",
    "ctl-sensory-rule-relevant",
    "ctl-legend-relevant",
    "ctl-button-name-relevant",
    "ctl-validation-relevant",
    "ctl-office-docs-alt",
    "ctl-consistent-lang",
    "ctl-consistent-page-heading",
  ]),
);

function wcagAaControlIds(): string[] {
  return rgaaControls
    .filter(
      (control) =>
        !WCAG_AAA_IDS.has(control.id) && !WCAG_FULL_ONLY_IDS.has(control.id),
    )
    .map((control) => control.id);
}

function rgaaAndWcagAaControlIds(): string[] {
  const ids = new Set([
    ...rgaaPresets.flatMap((preset) => preset.controlIds),
    ...wcagAaControlIds(),
  ]);
  return [...ids];
}

export const wcagPresets: FrameworkPreset[] = [
  {
    id: "preset-wcag-aa",
    name: "WCAG 2.2 AA",
    description: "Core WCAG 2.2 AA success criteria",
    frameworkId: wcagFramework.id,
    controlIds: wcagAaControlIds(),
  },
  {
    id: "preset-rgaa-wcag-aa",
    name: "RGAA 4 + WCAG 2.2 AA",
    description: "Every RGAA 4 control and every WCAG 2.2 AA control, no AAA",
    frameworkId: wcagFramework.id,
    controlIds: rgaaAndWcagAaControlIds(),
  },
  {
    id: "preset-wcag-full",
    name: "Everything: RGAA 4 + WCAG 2.2, with AAA",
    description:
      "Every control ComplyLoop has: RGAA 4, WCAG 2.2 AA and its six AAA criteria",
    frameworkId: wcagFramework.id,
    controlIds: rgaaControls.map((control) => control.id),
  },
];
