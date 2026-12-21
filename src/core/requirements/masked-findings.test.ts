import { describe, expect, it } from "vitest";

import type { Requirement } from "@complyloop/analysis-core/contract/entities";

import { stickyDecisionAt } from "./masked-findings";

function requirement(overrides: Partial<Requirement> = {}): Requirement {
  return {
    id: "req-1",
    projectId: "proj-1",
    controlId: "rgaa-1-1",
    status: "passed",
    determination: "human_review",
    updatedAt: "2026-01-03T00:00:00.000Z",
    ...overrides,
  };
}

describe("stickyDecisionAt", () => {
  it("returns the exception timestamp when present", () => {
    expect(
      stickyDecisionAt(
        requirement({
          exception: {
            reason: "accepted_risk",
            note: "",
            at: "2026-01-02T00:00:00.000Z",
          },
        }),
      ),
    ).toBe("2026-01-02T00:00:00.000Z");
  });

  it("returns undefined for a non-sticky requirement", () => {
    expect(stickyDecisionAt(requirement())).toBeUndefined();
  });
});
