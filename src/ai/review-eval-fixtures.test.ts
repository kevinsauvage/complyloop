import { describe, expect, it } from "vitest";

import { reviewCriterionFor } from "@complyloop/analysis-core/catalog/rgaa/review-criteria";
import {
  chromiumExecutableAvailable,
  PLAYWRIGHT_TEST_TIMEOUT_MS,
  withProbePage,
} from "@complyloop/analysis-core/runtime/custom-checks/playwright-page";
import { extractReviewPackItems } from "@complyloop/analysis-core/runtime/review-pack";

import { REVIEW_EVAL_FIXTURES } from "../../scripts/review-eval-fixtures";

describe("review eval fixtures", () => {
  it("pair a good and a bad page for every criterion they cover", () => {
    const byControl = Map.groupBy(REVIEW_EVAL_FIXTURES, (f) => f.controlId);
    for (const [controlId, fixtures] of byControl) {
      expect(reviewCriterionFor(controlId), controlId).toBeDefined();
      expect(fixtures.map((f) => f.expected).sort(), controlId).toEqual([
        "looks_ok",
        "looks_wrong",
      ]);
    }
  });

  it.skipIf(!chromiumExecutableAvailable())(
    "give every fixture something to review",
    async () => {
      for (const fixture of REVIEW_EVAL_FIXTURES) {
        const criterion = reviewCriterionFor(fixture.controlId);
        if (!criterion) throw new Error(fixture.controlId);
        await withProbePage(fixture.html, async (page) => {
          const items = await extractReviewPackItems(page, criterion.pack);
          expect(items.length, fixture.name).toBeGreaterThan(0);
        });
      }
    },
    PLAYWRIGHT_TEST_TIMEOUT_MS * 2,
  );
});
