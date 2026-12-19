import { describe, expect, it } from "vitest";

import type { AssessmentJobEvent } from "@/core/assessment/assessment-job-events";

import { buildRunView } from "./run-view";

const at = (second: number) => `2026-01-01T00:00:0${second}.000Z`;
const stage = (
  id: number,
  attempt: number,
  name: string,
): AssessmentJobEvent => ({
  id,
  attempt,
  at: at(id),
  kind: "stage",
  detail: { stage: name },
});
const page = (id: number, state: "started" | "done"): AssessmentJobEvent => ({
  id,
  attempt: 2,
  at: at(id),
  kind: "page",
  detail: {
    route: "/about",
    index: 1,
    total: 2,
    state,
    checks: [
      { checkId: "img-alt", outcome: "failed", count: 3 },
      { checkId: "out-of-scope", outcome: "failed", count: 1 },
    ],
  },
});
const options = {
  labels: {
    "img-alt": { code: "1.1", title: "t", description: "d", theme: "Images" },
  },
  routes: ["/about", "/contact"],
};

describe("buildRunView", () => {
  it("shows every stage and page of the newest attempt while running", () => {
    const view = buildRunView(
      [stage(1, 1, "ast"), stage(2, 2, "runtime"), page(3, "done")],
      { ...options, status: "running" },
    );

    expect(view.attempt).toBe(2);
    expect(view.stages.map((s) => s.state)).toEqual([
      "pending",
      "pending",
      "pending",
      "running",
      "pending",
      "pending",
    ]);
    expect(view.pages.map((p) => [p.route, p.state])).toEqual([
      ["/about", "done"],
      ["/contact", "waiting"],
    ]);
    expect(view.pages[0]?.checks.map((c) => c.checkId)).toEqual(["img-alt"]);
    expect(view.latestDone).toBe(1);
  });

  it("says a page did not finish once the run is over", () => {
    const view = buildRunView([page(3, "started")], {
      ...options,
      status: "failed",
    });
    expect(view.pages[0]?.state).toBe("unfinished");
    expect(view.stages[0]?.state).toBe("skipped");
  });

  it.each(["failed", "cancelled", "queued"] as const)(
    "marks the stage a %s run stopped in",
    (status) => {
      const view = buildRunView([stage(1, 1, "ast")], { ...options, status });
      expect(view.stages[2]?.state).toBe("failed");
    },
  );

  it("does not claim a live audit when no page was audited", () => {
    const view = buildRunView([stage(1, 1, "runtime"), stage(2, 1, "apply")], {
      ...options,
      status: "succeeded",
    });
    expect(view.stages[3]?.state).toBe("skipped");
    expect(view.stages[5]?.state).toBe("done");
  });
});
