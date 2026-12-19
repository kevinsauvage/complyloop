import { describe, expect, it } from "vitest";

import { presetById } from "../registry.ts";
import { rgaaControls } from "../rgaa/controls.ts";

describe("WCAG preset tiers", () => {
  it("keeps AAA-only controls out of the AA preset", () => {
    const aa = presetById("preset-wcag-aa");
    expect(aa).toBeDefined();
    expect(aa?.controlIds).not.toContain("ctl-accessible-auth-enhanced");
    expect(aa?.controlIds).not.toContain("ctl-color-contrast-enhanced");
    expect(aa?.controlIds).not.toContain("ctl-reduced-motion");
    expect(aa?.controlIds).not.toContain("ctl-focus-not-obscured-enhanced");
    expect(aa?.controlIds).not.toContain("ctl-focus-appearance");
    expect(aa?.controlIds).not.toContain("ctl-target-size-enhanced");
    expect(aa?.controlIds).toContain("ctl-forced-colors");
  });

  it("includes new AA gap checks in the AA preset", () => {
    const aa = presetById("preset-wcag-aa");
    expect(aa?.controlIds).toContain("ctl-error-prevention");
    expect(aa?.controlIds).toContain("ctl-captcha-alternative");
    expect(aa?.controlIds).toContain("ctl-supplementary-content-keyboard");
    expect(aa?.controlIds).toContain("ctl-media-identification");
  });

  it("covers every A and AA criterion of the catalog in the AA preset", () => {
    const aa = new Set(presetById("preset-wcag-aa")?.controlIds);
    const codeOf = (control: (typeof rgaaControls)[number]) =>
      [control.code, control.secondaryCode].find((c) => c.startsWith("WCAG"));
    const covered = new Set(
      rgaaControls.filter((c) => aa.has(c.id)).map(codeOf),
    );
    const missing = new Set(
      rgaaControls.map(codeOf).filter((code) => code && !covered.has(code)),
    );

    expect([...missing].sort()).toEqual([
      "WCAG 1.4.6",
      "WCAG 2.3.3",
      "WCAG 2.4.12",
      "WCAG 2.4.13",
      "WCAG 2.5.5",
      "WCAG 3.3.9",
    ]);
  });

  it("combines all of RGAA 4 and WCAG 2.2 AA without AAA", () => {
    const both = new Set(presetById("preset-rgaa-wcag-aa")?.controlIds);
    const expected = new Set([
      ...(presetById("preset-rgaa-full")?.controlIds ?? []),
      ...(presetById("preset-wcag-aa")?.controlIds ?? []),
    ]);

    expect(both).toEqual(expected);
    expect(both).not.toContain("ctl-target-size-enhanced");
    expect(both).not.toContain("ctl-color-contrast-enhanced");
  });
});
