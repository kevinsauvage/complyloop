import { describe, expect, it } from "vitest";

import { CHECK_IDS } from "../../check-registry.ts";
import { rgaaControls } from "./controls.ts";
import { OFFICIAL_TESTS, officialTestCounts } from "./official-tests.ts";

const TESTS_PER_THEME = [59, 2, 15, 25, 15, 6, 11, 13, 9, 29, 34, 19, 21];

describe("RGAA 4.1.2 official tests", () => {
  it("lists 258 unique tests with the official per-theme counts", () => {
    expect(OFFICIAL_TESTS).toHaveLength(258);
    expect(new Set(OFFICIAL_TESTS.map((t) => t.id)).size).toBe(258);
    const perTheme = TESTS_PER_THEME.map(
      (_, i) =>
        OFFICIAL_TESTS.filter((t) => t.id.startsWith(`${i + 1}.`)).length,
    );
    expect(perTheme).toEqual(TESTS_PER_THEME);
  });

  it("covers exactly the 106 catalog criteria", () => {
    const catalog = new Set(
      rgaaControls
        .map((c) =>
          [c.code, c.secondaryCode].find((code) => code.startsWith("RGAA")),
        )
        .filter((code): code is string => code !== undefined)
        .map((code) => code.replace("RGAA ", "")),
    );
    const listed = new Set(OFFICIAL_TESTS.map((t) => t.criterion));
    expect([...listed].sort()).toEqual([...catalog].sort());
    expect(listed.size).toBe(106);
  });

  it("references only registered checks, and only on covered or partial tests", () => {
    const registered = new Set<string>(CHECK_IDS);
    for (const t of OFFICIAL_TESTS) {
      expect(t.id.startsWith(`${t.criterion}.`)).toBe(true);
      for (const id of t.checkIds) expect(registered.has(id)).toBe(true);
      const checked = t.coverage === "covered" || t.coverage === "partial";
      expect(t.checkIds.length > 0).toBe(checked);
    }
  });

  it("counts partial as checked", () => {
    expect(officialTestCounts("1.1")).toEqual({
      total: 8,
      covered: 4,
      partial: 4,
    });
    expect(officialTestCounts("99.9")).toEqual({
      total: 0,
      covered: 0,
      partial: 0,
    });
  });
});
