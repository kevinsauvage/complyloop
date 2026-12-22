import { describe, expect, it } from "vitest";

import {
  findingsListHref,
  hasActiveFindingFilters,
  parseFindingListParams,
} from "./findings";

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
});
