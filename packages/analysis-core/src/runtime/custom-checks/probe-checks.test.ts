import { describe, expect, it } from "vitest";

import { RUNTIME_PROBE_IDS } from "./index.ts";
import { checkIdsForFailedProbes } from "./probe-checks.ts";
import { CUSTOM_PROBE_CHECK_IDS } from "./types.ts";

describe("checkIdsForFailedProbes", () => {
  it("maps every runtime probe, so a failed probe blocks every check it feeds", () => {
    const reachable = checkIdsForFailedProbes(RUNTIME_PROBE_IDS);
    expect(CUSTOM_PROBE_CHECK_IDS.filter((id) => !reachable.has(id))).toEqual(
      [],
    );
  });

  it("returns the several checks of a multi-check probe", () => {
    expect([...checkIdsForFailedProbes(["focus"])].sort()).toEqual([
      "focus-not-obscured",
      "focus-removed",
      "focus-visible",
      "keyboard-trap",
    ]);
  });
});
