import { describe, expect, it } from "vitest";

import { rgaaControls } from "./controls.ts";

/** Criteria per theme (1 to 13) in RGAA 4.1.2, 106 in total. */
const OFFICIAL_CRITERIA_PER_THEME = [
  9, 2, 3, 13, 8, 2, 5, 10, 4, 14, 13, 11, 12,
];

describe("RGAA 4.1.2 catalog", () => {
  it("has exactly the official criteria, no more and no fewer", () => {
    const official = OFFICIAL_CRITERIA_PER_THEME.flatMap((count, theme) =>
      Array.from({ length: count }, (_, i) => `${theme + 1}.${i + 1}`),
    );
    const ours = rgaaControls
      .map((control) =>
        [control.code, control.secondaryCode].find((code) =>
          code.startsWith("RGAA"),
        ),
      )
      .filter((code): code is string => code !== undefined)
      .map((code) => code.replace("RGAA ", ""));

    expect([...new Set(ours)].sort()).toEqual([...official].sort());
  });
});
