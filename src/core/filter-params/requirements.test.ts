import { describe, expect, it } from "vitest";

import {
  parseRequirementFilters,
  requirementsFilterHref,
} from "./requirements";

describe("parseRequirementFilters", () => {
  it("reads every filter from the URL", () => {
    expect(
      parseRequirementFilters(
        {
          status: "failed",
          q: " title ",
          topic: "forms",
          ai: "available",
          need: "person",
        },
        ["images", "forms"],
      ),
    ).toEqual({
      status: "failed",
      q: "title",
      topic: "forms",
      ai: "available",
      need: "person",
    });
  });

  it("ignores unknown values", () => {
    const filters = parseRequirementFilters(
      { status: "x", topic: "x", ai: "x", need: "x", q: "  " },
      ["forms"],
    );
    expect(Object.values(filters).filter(Boolean)).toEqual([]);
  });
});

describe("requirementsFilterHref", () => {
  it("leaves out unset filters", () => {
    expect(requirementsFilterHref("p1", { topic: "forms", q: undefined })).toBe(
      "/projects/p1/requirements?topic=forms",
    );
  });
});
