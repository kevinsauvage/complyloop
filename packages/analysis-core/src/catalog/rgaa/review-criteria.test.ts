import { describe, expect, it } from "vitest";

import { rgaaControls } from "./controls.ts";
import { REVIEW_CRITERIA, reviewCriterionFor } from "./review-criteria.ts";

describe("review criteria", () => {
  it("only cover manual controls that exist", () => {
    for (const criterion of REVIEW_CRITERIA) {
      const control = rgaaControls.find((c) => c.id === criterion.controlId);
      expect(control, criterion.controlId).toBeDefined();
      expect(control?.checkId, criterion.controlId).toBeNull();
    }
  });

  it("list each control once", () => {
    const ids = REVIEW_CRITERIA.map((criterion) => criterion.controlId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(reviewCriterionFor("ctl-img-alt")).toBeUndefined();
  });
});
