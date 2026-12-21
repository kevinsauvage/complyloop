import type { FrameworkPreset } from "../registry.ts";
import { rgaaControls, rgaaFramework } from "./controls";

/** Only RGAA-coded controls: WCAG-only rows (2.4.13, 2.5.8) must not leak into an RGAA assessment. */
const rgaaCodedControls = rgaaControls.filter((control) =>
  control.code.startsWith("RGAA"),
);

export const rgaaPresets: FrameworkPreset[] = [
  {
    id: "preset-rgaa-full",
    name: "Full RGAA 4",
    description:
      "Every RGAA 4 catalog control (WCAG-only additions are excluded).",
    frameworkId: rgaaFramework.id,
    controlIds: rgaaCodedControls.map((control) => control.id),
  },
];
