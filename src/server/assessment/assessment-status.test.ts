import { afterEach, describe, expect, it, vi } from "vitest";

import * as registry from "@complyloop/analysis-core/catalog/registry";
import {
  rgaaControls,
  rgaaFramework,
} from "@complyloop/analysis-core/catalog/rgaa/controls";
import type {
  Finding,
  Requirement,
} from "@complyloop/analysis-core/contract/entities";
import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { emptyWorkspaceSlice } from "@complyloop/db/types";

import { testControl } from "@/test-fixtures/control";
import { testFinding } from "@/test-fixtures/finding";
import { testProject } from "@/test-fixtures/project";

import {
  assertAssessableCatalog,
  controlsInScope,
  findingsInScope,
  requirementsInScope,
} from "../workspace/project-scope";
import { refreshRequirementStatuses } from "./assessment-status";

function project(partial: Partial<Project> & Pick<Project, "id">): Project {
  return testProject(partial);
}

afterEach(() => {
  vi.restoreAllMocks();
});

function applyRefresh(
  db: ReturnType<typeof emptyWorkspaceSlice>,
  projectId: string,
  options: Parameters<typeof refreshRequirementStatuses>[0]["options"] = {},
  controlIds?: readonly string[],
) {
  const projectRow = db.projects.find(
    (candidate) => candidate.id === projectId,
  );
  if (!projectRow) throw new Error(`missing project ${projectId}`);
  const result = controlIds
    ? refreshRequirementStatuses({
        project: projectRow,
        findings: db.findings,
        requirements: db.requirements,
        controlIds,
        options,
      })
    : refreshRequirementStatuses({
        project: projectRow,
        findings: db.findings,
        requirements: db.requirements,
        options,
      });
  for (const requirement of result.requirements) {
    const index = db.requirements.findIndex((row) => row.id === requirement.id);
    if (index >= 0) db.requirements[index] = requirement;
    else db.requirements.push(requirement);
  }
  db.evidence.push(...result.evidence);
  return result;
}

describe("assessment scope filters", () => {
  it("keeps only in-scope requirements and findings for a preset", () => {
    vi.spyOn(registry, "presetById").mockReturnValue({
      id: "preset-test-img-alt",
      name: "Image alt only",
      description: "test preset",
      frameworkId: rgaaFramework.id,
      controlIds: ["ctl-img-alt"],
    });
    const scoped = project({
      id: "p1",
      defaultPresetId: "preset-test-img-alt",
    });
    const requirements: Requirement[] = [
      {
        id: "r1",
        projectId: "p1",
        controlId: "ctl-img-alt",
        status: "failed",
        determination: "automated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "r2",
        projectId: "p1",
        controlId: "ctl-button-name",
        status: "passed",
        determination: "automated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "r3",
        projectId: "other",
        controlId: "ctl-img-alt",
        status: "failed",
        determination: "automated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const findings: Finding[] = [
      testFinding({
        reason: "missing alt",
        location: {
          kind: "source",
          filePath: "A.tsx",
          line: 1,
          column: 1,
          snippet: "<img />",
          span: { start: 0, end: 7 },
        },
      }),
      testFinding({
        id: "f2",
        controlId: "ctl-button-name",
        checkId: "button-name",
        severity: "critical",
        reason: "unnamed",
        location: {
          kind: "source",
          filePath: "B.tsx",
          line: 1,
          column: 1,
          snippet: "<button />",
          span: { start: 0, end: 10 },
        },
      }),
    ];

    expect(requirementsInScope(requirements, scoped).map((r) => r.id)).toEqual([
      "r1",
    ]);
    expect(findingsInScope(findings, scoped).map((f) => f.id)).toEqual(["f1"]);
  });

  it("returns every project requirement when no scope is set", () => {
    const open = project({ id: "p1" });
    const requirements: Requirement[] = [
      {
        id: "r1",
        projectId: "p1",
        controlId: "ctl-img-alt",
        status: "failed",
        determination: "automated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "r2",
        projectId: "p1",
        controlId: "ctl-button-name",
        status: "passed",
        determination: "automated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    expect(requirementsInScope(requirements, open)).toHaveLength(2);
  });

  it("uses live Full RGAA membership from the preset", () => {
    const scoped = controlsInScope(
      project({
        id: "p1",
        defaultPresetId: "preset-rgaa-full",
      }),
    );
    expect(scoped.map((control) => control.id)).toContain("ctl-video-caption");
    expect(scoped).toHaveLength(
      rgaaControls.filter((control) => control.code.startsWith("RGAA")).length,
    );
  });
});

describe("refreshRequirementStatuses (targeted controlIds)", () => {
  it("re-derives only the requested controls", () => {
    const db = emptyWorkspaceSlice();
    db.projects = [project({ id: "p1" })];
    const controls = [
      testControl({ id: "c1", checkId: "img-alt" }),
      testControl({ id: "c2", checkId: "button-name" }),
    ];
    db.requirements = [
      {
        id: "r1",
        projectId: "p1",
        controlId: "c1",
        status: "failed",
        determination: "automated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "r2",
        projectId: "p1",
        controlId: "c2",
        status: "failed",
        determination: "automated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    applyRefresh(
      db,
      "p1",
      {
        runtimeRan: false,
        filesScanned: 5,
        controls,
      },
      ["c1"],
    );

    expect(
      db.requirements.find((item) => item.controlId === "c1")?.status,
    ).toBe("passed");
    expect(
      db.requirements.find((item) => item.controlId === "c2")?.status,
    ).toBe("failed");
  });
});

describe("refreshRequirementStatuses runtime-only", () => {
  it("does not pass color-contrast when the runtime audit did not run", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", { runtimeRan: false });

    expect(
      db.requirements.find(
        (requirement) => requirement.controlId === "ctl-color-contrast",
      )?.status,
    ).toBe("unable_to_verify");
  });

  it("passes color-contrast when runtime ran and there are no findings", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", { runtimeRan: true });

    expect(
      db.requirements.find(
        (requirement) => requirement.controlId === "ctl-color-contrast",
      )?.status,
    ).toBe("passed");
  });

  it("does not pass axe-only controls when the runtime audit did not run", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", { runtimeRan: false });

    expect(
      db.requirements.find(
        (requirement) => requirement.controlId === "ctl-table-headers",
      )?.status,
    ).toBe("unable_to_verify");
  });

  it("does not pass a runtime control whose probe failed", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", {
      runtimeRan: true,
      failedCheckIds: new Set(["color-contrast"]),
    });

    const status = (controlId: string) =>
      db.requirements.find((requirement) => requirement.controlId === controlId)
        ?.status;
    expect(status("ctl-color-contrast")).toBe("unable_to_verify");
    expect(status("ctl-table-headers")).toBe("passed");
  });

  it("passes axe-only controls when runtime ran and there are no findings", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", { runtimeRan: true });

    expect(
      db.requirements.find(
        (requirement) => requirement.controlId === "ctl-table-headers",
      )?.status,
    ).toBe("passed");
  });
});

describe("refreshRequirementStatuses site-level", () => {
  it("does not pass site-level checks when fewer than two pages were audited", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", {
      runtimeRan: true,
      siteLevelChecksRan: false,
    });

    expect(
      db.requirements.find(
        (requirement) => requirement.controlId === "ctl-multiple-ways",
      )?.status,
    ).toBe("unable_to_verify");
  });

  it("passes site-level checks when two pages were audited and there are no findings", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", {
      runtimeRan: true,
      siteLevelChecksRan: true,
    });

    expect(
      db.requirements.find(
        (requirement) => requirement.controlId === "ctl-multiple-ways",
      )?.status,
    ).toBe("passed");
  });
});

describe("refreshRequirementStatuses heuristic", () => {
  it("does not pass a heuristic check when the AST scan found no pattern", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", { runtimeRan: false });

    expect(
      db.requirements.find(
        (requirement) => requirement.controlId === "ctl-pointer-gesture",
      )?.status,
    ).toBe("unable_to_verify");
  });

  it("marks a heuristic check needs_review when it emitted a warning", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });
    db.findings.push({
      id: "f1",
      projectId: "p1",
      controlId: "ctl-pointer-gesture",
      assessmentId: "a1",
      checkId: "pointer-gesture",
      status: "open",
      kind: "warning",
      severity: "moderate",
      confidence: "medium",
      reason: "pointer gesture without keyboard equivalent",
      location: {
        kind: "source",
        filePath: "A.tsx",
        line: 1,
        column: 1,
        snippet: "<div />",
        span: { start: 0, end: 7 },
      },
      fix: null,
      explanations: [],
      detectedAt: "2026-01-01T00:00:00.000Z",
    });

    applyRefresh(db, "p1", { runtimeRan: false });

    expect(
      db.requirements.find(
        (requirement) => requirement.controlId === "ctl-pointer-gesture",
      )?.status,
    ).toBe("needs_review");
  });
});

describe("refreshRequirementStatuses html-validate-owned", () => {
  it("does not pass markup-nesting when runtime ran but html-validate did not", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", {
      runtimeRan: true,
      htmlValidateRan: false,
    });

    expect(
      db.requirements.find((r) => r.controlId === "ctl-markup-validity")
        ?.status,
    ).toBe("unable_to_verify");
  });
});

describe("refreshRequirementStatuses applicability-gated", () => {
  it("sets not_applicable when runtime confirmed no captcha on all pages", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", {
      runtimeRan: true,
      applicabilityFacts: new Map([
        ["captcha-alternative", "No CAPTCHA challenge in audited DOM."],
      ]),
    });

    expect(
      db.requirements.find((r) => r.controlId === "ctl-captcha-alternative")
        ?.status,
    ).toBe("not_applicable");
  });

  it("does not pass captcha-alternative when applicability was not confirmed", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", { runtimeRan: true });

    expect(
      db.requirements.find((r) => r.controlId === "ctl-captcha-alternative")
        ?.status,
    ).toBe("unable_to_verify");
  });

  it("still fails video-caption when a violation is open", () => {
    const db = emptyWorkspaceSlice();
    db.projects.push({
      id: "p1",
      name: "App",
      source: "github",
      orgId: "org-test",
      createdAt: new Date().toISOString(),
    });
    db.findings.push({
      id: "f1",
      projectId: "p1",
      controlId: "ctl-video-caption",
      assessmentId: "a1",
      checkId: "video-caption",
      status: "open",
      kind: "violation",
      severity: "serious",
      confidence: "high",
      reason: "Missing captions",
      location: {
        kind: "dom",
        url: "https://app/",
        selector: "video",
        snippet: "<video>",
      },
      analyzerId: "axe",
      fix: null,
      explanations: [],
      detectedAt: new Date().toISOString(),
    });

    applyRefresh(db, "p1", {
      runtimeRan: true,
      applicabilityFacts: new Map([
        ["video-caption", "No video, audio, or track elements in audited DOM."],
      ]),
    });

    expect(
      db.requirements.find((r) => r.controlId === "ctl-video-caption")?.status,
    ).toBe("failed");
  });
});

describe("assertAssessableCatalog", () => {
  it("throws when the catalog is unavailable", () => {
    const project = testProject({
      defaultPresetId: "preset-rgaa-full",
    });

    expect(() => assertAssessableCatalog(project, [])).toThrow(
      /Compliance catalog is unavailable/,
    );
  });
});

describe("refreshRequirementStatuses (manual controls)", () => {
  const manual = testControl({ id: "ctl-manual", checkId: null });
  const requirement = (partial: Partial<Requirement> = {}): Requirement => ({
    id: "r1",
    projectId: "p1",
    controlId: "ctl-manual",
    status: "unable_to_verify",
    determination: "automated",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  });
  const refresh = (requirements: Requirement[], findings: Finding[]) =>
    refreshRequirementStatuses({
      project: project({ id: "p1" }),
      findings,
      requirements,
      controlIds: ["ctl-manual"],
      options: { controls: [manual] },
    });
  const humanFinding = (partial: Partial<Finding> = {}) =>
    testFinding({
      projectId: "p1",
      controlId: "ctl-manual",
      checkId: "human-review",
      analyzerId: "human-review",
      ...partial,
    });

  it("stays unable_to_verify with no finding", () => {
    expect(refresh([requirement()], []).requirements).toEqual([]);
  });

  it("fails on an open human-review violation", () => {
    const [updated] = refresh([requirement()], [humanFinding()]).requirements;
    expect(updated?.status).toBe("failed");
  });

  it("asks for review on an open human-review warning", () => {
    const [updated] = refresh(
      [requirement()],
      [humanFinding({ kind: "warning" })],
    ).requirements;
    expect(updated?.status).toBe("needs_review");
  });

  it("re-arms a human pass given before the finding", () => {
    const [updated] = refresh(
      [
        requirement({
          status: "passed",
          determination: "human_review",
          humanPass: { note: "ok", at: "2025-12-01T00:00:00.000Z" },
        }),
      ],
      [humanFinding({ detectedAt: "2026-02-01T00:00:00.000Z" })],
    ).requirements;
    expect(updated?.status).toBe("failed");
  });

  it("keeps a human pass given after the finding", () => {
    expect(
      refresh(
        [
          requirement({
            status: "passed",
            determination: "human_review",
            humanPass: { note: "ok", at: "2026-03-01T00:00:00.000Z" },
          }),
        ],
        [humanFinding({ detectedAt: "2026-02-01T00:00:00.000Z" })],
      ).requirements,
    ).toEqual([]);
  });
});
