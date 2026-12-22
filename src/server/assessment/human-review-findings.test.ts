import { describe, expect, it, vi } from "vitest";

import type { DrizzleDb } from "@complyloop/db/postgres";

import { resolveOpenHumanReviewFindings } from "./human-review-findings";

const listOpenFindingsForControls = vi.hoisted(() => vi.fn());
const upsertFindings = vi.hoisted(() => vi.fn());
const insertEvidence = vi.hoisted(() => vi.fn());
const insertEvidenceRecords = vi.hoisted(() => vi.fn());

vi.mock("@complyloop/db/repo/findings", () => ({
  listOpenFindingsForControls,
  upsertFindings,
}));
vi.mock("@complyloop/db/repo/evidence", () => ({
  insertEvidence,
  insertEvidenceRecords,
}));
vi.mock("@complyloop/db/repo/remediations", () => ({
  upsertRemediations: vi.fn(),
}));

describe("resolveOpenHumanReviewFindings", () => {
  it("closes every open human-review finding with one evidence insert", async () => {
    listOpenFindingsForControls.mockResolvedValue([
      { id: "f1", analyzerId: "human-review", assessmentId: "a1" },
      { id: "f2", analyzerId: "human-review", assessmentId: "a1" },
      { id: "f3", analyzerId: "jsx-a11y", assessmentId: "a1" },
    ]);

    const closed = await resolveOpenHumanReviewFindings(
      {} as DrizzleDb,
      "p1",
      "rgaa-1.1",
      "checked by hand",
      "alice",
    );

    expect(closed).toBe(2);
    expect(insertEvidence).not.toHaveBeenCalled();
    expect(insertEvidenceRecords).toHaveBeenCalledTimes(1);
    const records = insertEvidenceRecords.mock.calls[0]?.[1] as {
      findingId: string;
      actor: string;
      projectId: string;
    }[];
    expect(records.map((record) => record.findingId)).toEqual(["f1", "f2"]);
    expect(records.every((record) => record.actor === "alice")).toBe(true);
    expect(records.every((record) => record.projectId === "p1")).toBe(true);
  });
});
