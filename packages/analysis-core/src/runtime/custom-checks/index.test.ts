import type { Page } from "playwright-core";
import { describe, expect, it, vi } from "vitest";

import type { CustomViolation } from "./types";

const violation = (
  id: CustomViolation["id"],
  nodes: CustomViolation["nodes"] = [{ html: "<x/>", target: ["#x"] }],
): CustomViolation => ({
  id,
  impact: "serious",
  description: id,
  help: id,
  nodes,
});

const mocks = vi.hoisted(() => ({
  textSpacingRuntimeViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  nonTextContrastViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  mediaKeyboardViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  cssOffUnderstandableViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  layoutTableLinearizationViolation:
    vi.fn<() => Promise<CustomViolation | null>>(),
  errorPreventionViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  captchaAlternativeViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  accessibleAuthEnhancedViolation:
    vi.fn<() => Promise<CustomViolation | null>>(),
  mediaIdentificationViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  supplementaryContentKeyboardViolation:
    vi.fn<() => Promise<CustomViolation | null>>(),
  dirValueViolations: vi.fn<() => Promise<CustomViolation[]>>(),
  tableHeaderOrientationViolation:
    vi.fn<() => Promise<CustomViolation | null>>(),
  focusCustomViolations: vi.fn<() => Promise<CustomViolation[]>>(),
  dialogFocusViolations: vi.fn<() => Promise<CustomViolation[]>>(),
  widgetKeyboardViolations: vi.fn<() => Promise<CustomViolation[]>>(),
  formErrorSubmitViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  liveRegionUpdatesViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  hoverContentViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  reducedMotionViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  reflowViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  verticalReflowViolation: vi.fn<() => Promise<CustomViolation | null>>(),
  targetSizeEnhancedViolation: vi.fn<() => Promise<CustomViolation | null>>(),
}));

vi.mock("./text-spacing-runtime.js", () => ({
  textSpacingRuntimeViolation: mocks.textSpacingRuntimeViolation,
}));
vi.mock("./non-text-contrast.js", () => ({
  nonTextContrastViolation: mocks.nonTextContrastViolation,
}));
vi.mock("./media-keyboard.js", () => ({
  mediaKeyboardViolation: mocks.mediaKeyboardViolation,
}));
vi.mock("./css-off-understandable.js", () => ({
  cssOffUnderstandableViolation: mocks.cssOffUnderstandableViolation,
}));
vi.mock("./layout-table-linearization.js", () => ({
  layoutTableLinearizationViolation: mocks.layoutTableLinearizationViolation,
}));
vi.mock("./error-prevention.js", () => ({
  errorPreventionViolation: mocks.errorPreventionViolation,
}));
vi.mock("./captcha-alternative.js", () => ({
  captchaAlternativeViolation: mocks.captchaAlternativeViolation,
}));
vi.mock("./accessible-auth-enhanced.js", () => ({
  accessibleAuthEnhancedViolation: mocks.accessibleAuthEnhancedViolation,
}));
vi.mock("./media-identification.js", () => ({
  mediaIdentificationViolation: mocks.mediaIdentificationViolation,
}));
vi.mock("./supplementary-content-keyboard.js", () => ({
  supplementaryContentKeyboardViolation:
    mocks.supplementaryContentKeyboardViolation,
}));
vi.mock("./focus.js", () => ({
  focusCustomViolations: mocks.focusCustomViolations,
}));
vi.mock("./dialog-focus.js", () => ({
  dialogFocusViolations: mocks.dialogFocusViolations,
}));
vi.mock("./widget-keyboard.js", () => ({
  widgetKeyboardViolations: mocks.widgetKeyboardViolations,
}));
vi.mock("./form-error-submit.js", () => ({
  formErrorSubmitViolation: mocks.formErrorSubmitViolation,
}));
vi.mock("./live-region-updates.js", () => ({
  liveRegionUpdatesViolation: mocks.liveRegionUpdatesViolation,
}));
vi.mock("./hover-content.js", () => ({
  hoverContentViolation: mocks.hoverContentViolation,
}));
vi.mock("./review-probes.js", () => ({
  REVIEW_MEASUREMENT_PROBES: [],
  REVIEW_VIEWPORT_PROBES: [],
}));
vi.mock("./dir-value.js", () => ({
  dirValueViolations: mocks.dirValueViolations,
}));
vi.mock("./table-header-orientation.js", () => ({
  tableHeaderOrientationViolation: mocks.tableHeaderOrientationViolation,
}));
vi.mock("./reduced-motion.js", () => ({
  reducedMotionViolation: mocks.reducedMotionViolation,
}));
vi.mock("./vertical-reflow.js", () => ({
  verticalReflowViolation: mocks.verticalReflowViolation,
}));
vi.mock("./reflow.js", () => ({
  reflowViolation: mocks.reflowViolation,
}));
vi.mock("./target-size-enhanced.js", () => ({
  targetSizeEnhancedViolation: mocks.targetSizeEnhancedViolation,
}));

vi.mock("./block-writes.js", () => ({
  silenceSockets: vi.fn(async () => () => undefined),
}));
vi.mock("../runtime-navigation.js", () => ({
  gotoForRuntimeAudit: vi.fn(async () => undefined),
}));

import { runCustomRuntimeChecks, runThemeSensitiveCustomChecks } from "./index";

const page = {
  evaluate: vi.fn(async () => undefined),
  mouse: { move: vi.fn(async () => undefined) },
  url: vi.fn(() => "https://app.example/"),
  goto: vi.fn(async () => undefined),
  context: vi.fn(() => ({})),
  waitForLoadState: vi.fn(async () => undefined),
  waitForTimeout: vi.fn(async () => undefined),
} as unknown as Page;

describe("runCustomRuntimeChecks", () => {
  it("merges optional, composite, and sequential violations into findings", async () => {
    mocks.textSpacingRuntimeViolation.mockResolvedValue(null);
    mocks.nonTextContrastViolation.mockResolvedValue(null);
    mocks.mediaKeyboardViolation.mockResolvedValue(null);
    mocks.cssOffUnderstandableViolation.mockResolvedValue(null);
    mocks.layoutTableLinearizationViolation.mockResolvedValue(null);
    mocks.errorPreventionViolation.mockResolvedValue(null);
    mocks.captchaAlternativeViolation.mockResolvedValue(null);
    mocks.accessibleAuthEnhancedViolation.mockResolvedValue(null);
    mocks.mediaIdentificationViolation.mockResolvedValue(null);
    mocks.supplementaryContentKeyboardViolation.mockResolvedValue(null);
    mocks.focusCustomViolations.mockResolvedValue([violation("focus-visible")]);
    mocks.dialogFocusViolations.mockResolvedValue([
      violation("dialog-keyboard"),
    ]);
    mocks.widgetKeyboardViolations.mockResolvedValue([
      violation("tabs-keyboard"),
    ]);
    mocks.formErrorSubmitViolation.mockResolvedValue(null);
    mocks.liveRegionUpdatesViolation.mockResolvedValue(null);
    mocks.hoverContentViolation.mockResolvedValue(null);
    mocks.reducedMotionViolation.mockResolvedValue(null);
    mocks.reflowViolation.mockResolvedValue(violation("reflow"));
    mocks.targetSizeEnhancedViolation.mockResolvedValue(null);
    mocks.dirValueViolations.mockResolvedValue([]);
    mocks.verticalReflowViolation.mockResolvedValue(null);
    mocks.tableHeaderOrientationViolation.mockResolvedValue(null);

    const results = await runCustomRuntimeChecks(page, "https://app.example/");

    expect(results.findings.map((result) => result.checkId).sort()).toEqual([
      "dialog-keyboard",
      "focus-visible",
      "reflow",
      "tabs-keyboard",
    ]);
    expect(
      results.findings.every(
        (result) => result.analyzerId === "playwright-custom",
      ),
    ).toBe(true);
    expect(results.probeFailures).toEqual([]);
  });

  it("contains a throwing probe and records it instead of aborting the audit (P2-5)", async () => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    for (const mock of [
      mocks.textSpacingRuntimeViolation,
      mocks.nonTextContrastViolation,
      mocks.mediaKeyboardViolation,
      mocks.cssOffUnderstandableViolation,
      mocks.layoutTableLinearizationViolation,
      mocks.errorPreventionViolation,
      mocks.captchaAlternativeViolation,
      mocks.accessibleAuthEnhancedViolation,
      mocks.mediaIdentificationViolation,
      mocks.supplementaryContentKeyboardViolation,
      mocks.formErrorSubmitViolation,
      mocks.liveRegionUpdatesViolation,
      mocks.hoverContentViolation,
      mocks.reflowViolation,
      mocks.targetSizeEnhancedViolation,
    ]) {
      mock.mockResolvedValue(null);
    }
    mocks.focusCustomViolations.mockResolvedValue([]);
    mocks.dialogFocusViolations.mockResolvedValue([]);
    mocks.widgetKeyboardViolations.mockResolvedValue([]);
    // One flaky probe (e.g. frozen matchMedia emulation) throws.
    mocks.reducedMotionViolation.mockRejectedValue(new Error("evaluate hung"));
    mocks.reflowViolation.mockResolvedValue(violation("reflow"));

    const results = await runCustomRuntimeChecks(page, "https://app.example/");

    expect(results.probeFailures).toEqual(["reduced-motion"]);
    expect(results.findings.map((result) => result.checkId)).toEqual([
      "reflow",
    ]);
  });
});

describe("runThemeSensitiveCustomChecks", () => {
  it("returns focus and contrast violations for the theme pass", async () => {
    mocks.focusCustomViolations.mockResolvedValue([violation("focus-visible")]);
    mocks.nonTextContrastViolation.mockResolvedValue(
      violation("non-text-contrast"),
    );

    const results = await runThemeSensitiveCustomChecks(
      page,
      "https://app.example/",
    );

    expect(results.findings.map((result) => result.checkId)).toEqual([
      "focus-visible",
      "non-text-contrast",
    ]);
    expect(results.probeFailures).toEqual([]);
  });

  it("omits contrast when the check is clean", async () => {
    mocks.focusCustomViolations.mockResolvedValue([]);
    mocks.nonTextContrastViolation.mockResolvedValue(null);

    const results = await runThemeSensitiveCustomChecks(
      page,
      "https://app.example/",
    );
    expect(results.findings).toEqual([]);
    expect(results.probeFailures).toEqual([]);
  });
});
