import { describe, expect, it } from "vitest";

import type { Finding } from "@complyloop/analysis-core/contract/entities";

import {
  filterFindings,
  findingsListHref,
  hasActiveFindingFilters,
  parseFindingListParams,
} from "./findings";

const finding = (id: string, controlId: string) =>
  ({ id, controlId }) as unknown as Finding;
const context = { controls: [], remediationStatusFor: () => undefined };

describe("hide filter", () => {
  it("parses a comma list, trims and dedupes it", () => {
    expect(parseFindingListParams({ hide: " a ,b,a,," }).hide).toEqual([
      "a",
      "b",
    ]);
    expect(parseFindingListParams({}).hide).toBeUndefined();
  });

  it("counts as an active filter and survives in the list href", () => {
    const params = parseFindingListParams({ hide: "a,b" });
    expect(hasActiveFindingFilters(params)).toBe(true);
    expect(findingsListHref("p1", params)).toContain("hide=a%2Cb");
  });

  it("removes findings of hidden rules only", () => {
    const list = [finding("1", "a"), finding("2", "b"), finding("3", "c")];
    const kept = filterFindings(list, { hide: ["a", "c"] }, context);
    expect(kept.map((item) => item.id)).toEqual(["2"]);
  });
});
