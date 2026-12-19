import { describe, expect, it } from "vitest";

import { pageCheckOutcomes } from "./findings";

const node = { html: "<a>", target: ["a"] };
const rule = (id: string) => ({
  id,
  impact: "serious" as const,
  description: id,
  help: id,
  nodes: [node],
});

describe("pageCheckOutcomes", () => {
  it("keeps one row per check, with the worst outcome", () => {
    const rows = pageCheckOutcomes({
      url: "https://preview.example.com/",
      violations: [rule("aria-roles")],
      incomplete: [rule("aria-allowed-role")],
      passes: [
        { id: "aria-roles", count: 4 },
        { id: "document-title", count: 1 },
        { id: "not-a-mapped-rule", count: 1 },
      ],
    });

    expect(rows.map((row) => [row.checkId, row.outcome])).toEqual([
      ["aria-role", "failed"],
      ["document-title", "passed"],
    ]);
  });
});
