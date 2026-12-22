import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buttonNameCheck } from "@complyloop/analysis-core/checks/families/names";
import type {
  ProposedFix,
  SourceLocation,
} from "@complyloop/analysis-core/contract/finding-types";
import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { parseSource } from "@complyloop/analysis-core/parse";

import { testFinding } from "@/test-fixtures/finding";

import type { ProjectRows } from "../workspace/project-rows";
import {
  buildSuggestion,
  createFinding,
  isRouteOutOfScope,
  locateFindingInProject,
  mergeFix,
  reconcileControlFindings,
  sameInstance,
  shouldResolveOpenFinding,
} from "./assessment-findings";

function emptyRows(): ProjectRows {
  return {
    findings: [],
    remediations: [],
    requirements: [],
    evidence: [],
  };
}

const project: Project = {
  id: "proj-1",
  name: "Demo",
  source: "github",
  createdAt: "2026-01-01T00:00:00.000Z",
  orgId: "org-1",
  runtimeBaseUrl: "https://app.example",
  runtimeRoutes: ["/"],
};

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function sourceLoc(
  partial: Omit<SourceLocation, "kind" | "column" | "span"> &
    Partial<Pick<SourceLocation, "column" | "span">>,
): SourceLocation {
  return {
    kind: "source",
    column: partial.column ?? 1,
    span: partial.span ?? { start: 0, end: 1 },
    filePath: partial.filePath,
    line: partial.line,
    snippet: partial.snippet,
  };
}

describe("createFinding analyzer evidence", () => {
  it("persists analyzer fields on the finding and evidence detail", () => {
    const rows = emptyRows();

    createFinding(
      rows,
      project,
      "/tmp",
      "ctl-markup-validity",
      "assessment-1",
      {
        checkId: "markup-nesting",
        kind: "violation",
        severity: "moderate",
        confidence: "medium",
        reason:
          "Live DOM serialization (html-validate 11.12.0, not SSR/source HTML): [element-permitted-order] invalid nesting",
        location: {
          kind: "dom",
          url: "https://app.example/",
          selector: "table",
          snippet: "<table><td>x</td></table>",
        },
        fix: null,
        analyzerId: "html-validate",
        analyzerRuleId: "element-permitted-order",
        analyzerVersion: "11.12.0",
        validationInput: "live-dom-serialization",
        validationRules: ["element-permitted-content", "close-order"],
        doctypeIncludedInInput: false,
        contributingAnalyzers: [{ analyzerId: "axe", analyzerRuleId: "list" }],
      },
    );

    expect(rows.findings[0]).toMatchObject({
      analyzerId: "html-validate",
      analyzerRuleId: "element-permitted-order",
      analyzerVersion: "11.12.0",
      contributingAnalyzers: [{ analyzerId: "axe", analyzerRuleId: "list" }],
    });
    expect(rows.evidence[0]?.detail).toMatchObject({
      analyzerId: "html-validate",
      analyzerRuleId: "element-permitted-order",
      analyzerVersion: "11.12.0",
      validationInput: "live-dom-serialization",
      validationRules: ["element-permitted-content", "close-order"],
      doctypeIncludedInInput: false,
      contributingAnalyzers: [{ analyzerId: "axe", analyzerRuleId: "list" }],
    });
  });
});

describe("reconcileControlFindings", () => {
  it("re-opens an accepted-risk dismissal on re-detection, keeping its first detection time", () => {
    const dismissed = testFinding({
      id: "f-dismissed",
      reason: "Old explanation",
      projectId: project.id,
      controlId: "ctl-img-alt",
      assessmentId: "a0",
      status: "dismissed",
      detectedAt: "2026-01-01T00:00:00.000Z",
      dismissal: {
        reason: "accepted_risk",
        note: "Placeholder asset",
        at: "2026-01-02T00:00:00.000Z",
      },
      location: sourceLoc({
        filePath: "Hero.tsx",
        line: 1,
        snippet: '<img src="/hero.png" />',
      }),
    });
    const rows = emptyRows();
    rows.findings.push(dismissed);
    const raw = {
      checkId: "img-alt" as const,
      kind: "violation" as const,
      severity: "serious" as const,
      confidence: "high" as const,
      reason: "Missing alt",
      location: sourceLoc({
        filePath: "Hero.tsx",
        line: 1,
        snippet: '<img src="/hero.png" />',
      }),
      fix: null,
    };

    reconcileControlFindings({
      rows,
      project,
      control: {
        id: "ctl-img-alt",
        frameworkId: "rgaa",
        code: "RGAA 1.1",
        secondaryCode: "WCAG 1.1.1",
        title: "Images",
        description: "Images have text alternatives",
        checkId: "img-alt",
      },
      assessmentId: "a1",
      rootPath: "/tmp",
      rawForControl: [raw, { ...raw }],
      openFindings: rows.findings.filter(
        (finding) => finding.status === "open",
      ),
      dismissedFindings: rows.findings.filter(
        (finding) => finding.status === "dismissed",
      ),
      scopedFileSet: null,
      runtimeRan: false,
      onFindingResolved: () => {},
    });

    expect(rows.findings).toHaveLength(1);
    expect(dismissed.status).toBe("open");
    expect(dismissed.assessmentId).toBe("a1");
    expect(dismissed.reason).toBe("Missing alt");
    expect(dismissed.dismissal).toBeUndefined();
    // Not a new finding: a fresh date would revoke later requirement decisions.
    expect(dismissed.detectedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(
      rows.evidence.some(
        (record) =>
          record.findingId === dismissed.id &&
          record.detail?.event === "re-detected",
      ),
    ).toBe(true);
  });

  it.each(["false_positive", "not_applicable"] as const)(
    "keeps a %s dismissal while the same instance is still detected",
    (reason) => {
      const dismissed = testFinding({
        id: "f-dismissed",
        projectId: project.id,
        controlId: "ctl-img-alt",
        status: "dismissed",
        dismissal: {
          reason,
          note: "Decorative",
          at: "2026-01-02T00:00:00.000Z",
        },
        location: sourceLoc({
          filePath: "Hero.tsx",
          line: 1,
          snippet: '<img src="/hero.png" />',
        }),
      });
      const rows = emptyRows();
      rows.findings.push(dismissed);
      const moved = sourceLoc({
        filePath: "Hero.tsx",
        line: 4,
        snippet: '<img src="/hero.png" />',
      });

      reconcileControlFindings({
        rows,
        project,
        control: {
          id: "ctl-img-alt",
          frameworkId: "rgaa",
          code: "RGAA 1.1",
          secondaryCode: "WCAG 1.1.1",
          title: "Images",
          description: "Images have text alternatives",
          checkId: "img-alt",
        },
        assessmentId: "a1",
        rootPath: "/tmp",
        rawForControl: [
          {
            checkId: "img-alt",
            kind: "violation",
            severity: "serious",
            confidence: "high",
            reason: "Missing alt",
            location: moved,
            fix: null,
          },
        ],
        openFindings: [],
        dismissedFindings: [dismissed],
        scopedFileSet: null,
        runtimeRan: false,
        onFindingResolved: () => {},
      });

      expect(rows.findings).toHaveLength(1);
      expect(dismissed.status).toBe("dismissed");
      expect(dismissed.dismissal?.reason).toBe(reason);
      // Tracks the instance as the code around it moves.
      expect(dismissed.location).toEqual(moved);
      expect(rows.evidence).toEqual([]);
    },
  );

  it("updates kind/severity/confidence when an open finding is re-detected with a changed verdict", () => {
    const existing = testFinding({
      id: "f-open",
      projectId: project.id,
      controlId: "ctl-x",
      assessmentId: "a0",
      status: "open",
      kind: "violation",
      severity: "serious",
      confidence: "high",
      location: sourceLoc({
        filePath: "A.tsx",
        line: 3,
        snippet: "<a>x</a>",
      }),
    });
    const rows = emptyRows();
    rows.findings.push(existing);
    const raw = {
      checkId: "non-text-contrast" as const,
      kind: "warning" as const,
      severity: "moderate" as const,
      confidence: "medium" as const,
      reason: "Chrome contrast",
      location: sourceLoc({ filePath: "A.tsx", line: 3, snippet: "<a>x</a>" }),
      fix: null,
    };

    reconcileControlFindings({
      rows,
      project,
      control: {
        id: "ctl-x",
        frameworkId: "rgaa",
        code: "RGAA 3.3",
        secondaryCode: "WCAG 1.4.11",
        title: "Non-text contrast",
        description: "Controls remain visible",
        checkId: "non-text-contrast",
      },
      assessmentId: "a1",
      rootPath: "/tmp",
      rawForControl: [raw],
      openFindings: rows.findings.filter(
        (finding) => finding.status === "open",
      ),
      dismissedFindings: [],
      scopedFileSet: null,
      runtimeRan: true,
      onFindingResolved: () => {},
    });

    expect(existing.kind).toBe("warning");
    expect(existing.severity).toBe("moderate");
    expect(existing.confidence).toBe("medium");
  });

  it("keeps a dismissal when the re-detected snippet differs on the same line", () => {
    const dismissed = testFinding({
      id: "f-dismissed",
      projectId: project.id,
      controlId: "ctl-img-alt",
      assessmentId: "a0",
      status: "dismissed",
      dismissal: {
        reason: "accepted_risk",
        note: "Placeholder asset",
        at: "2026-01-02T00:00:00.000Z",
      },
      location: sourceLoc({
        filePath: "Hero.tsx",
        line: 1,
        snippet: '<img src="/hero.png" />',
      }),
    });
    const rows = emptyRows();
    rows.findings.push(dismissed);

    reconcileControlFindings({
      rows,
      project,
      control: {
        id: "ctl-img-alt",
        frameworkId: "rgaa",
        code: "RGAA 1.1",
        secondaryCode: "WCAG 1.1.1",
        title: "Images",
        description: "Images have text alternatives",
        checkId: "img-alt",
      },
      assessmentId: "a1",
      rootPath: "/tmp",
      rawForControl: [
        {
          checkId: "img-alt" as const,
          kind: "violation" as const,
          severity: "serious" as const,
          confidence: "high" as const,
          reason: "Missing alt",
          location: sourceLoc({
            filePath: "Hero.tsx",
            line: 1,
            snippet: '<img src="/other.png" />',
          }),
          fix: null,
        },
      ],
      openFindings: rows.findings.filter(
        (finding) => finding.status === "open",
      ),
      dismissedFindings: rows.findings.filter(
        (finding) => finding.status === "dismissed",
      ),
      scopedFileSet: null,
      runtimeRan: false,
      onFindingResolved: () => {},
    });

    expect(dismissed.status).toBe("dismissed");
    expect(
      rows.findings.filter((finding) => finding.status === "open"),
    ).toHaveLength(1);
  });

  it("resolves an open finding the latest assessment no longer reports", () => {
    const open = testFinding({
      id: "f-open",
      projectId: project.id,
      controlId: "ctl-img-alt",
      status: "open",
      location: sourceLoc({
        filePath: "Hero.tsx",
        line: 1,
        snippet: '<img src="/hero.png" />',
      }),
    });
    const rows = emptyRows();
    rows.findings.push(open);
    const resolved: string[] = [];

    reconcileControlFindings({
      rows,
      project,
      control: {
        id: "ctl-img-alt",
        frameworkId: "rgaa",
        code: "RGAA 1.1",
        secondaryCode: "WCAG 1.1.1",
        title: "Images",
        description: "Images have text alternatives",
        checkId: "img-alt",
      },
      assessmentId: "a1",
      rootPath: "/tmp",
      rawForControl: [],
      openFindings: [open],
      dismissedFindings: [],
      scopedFileSet: null,
      runtimeRan: false,
      onFindingResolved: (finding) => resolved.push(finding.id),
    });

    expect(open.status).toBe("resolved");
    expect(open.resolvedNote).toMatch(/No longer detected/);
    expect(resolved).toEqual(["f-open"]);
    expect(
      rows.evidence.some(
        (record) =>
          record.findingId === "f-open" && record.detail?.event === "resolved",
      ),
    ).toBe(true);
  });

  it("does not rewrite assessmentId when an open finding matches", () => {
    const open = testFinding({
      id: "f-open",
      projectId: project.id,
      controlId: "ctl-img-alt",
      assessmentId: "a0",
      status: "open",
      location: sourceLoc({
        filePath: "Hero.tsx",
        line: 1,
        snippet: '<img src="/hero.png" />',
      }),
    });
    const rows = emptyRows();
    rows.findings.push(open);
    const raw = {
      checkId: "img-alt" as const,
      kind: "violation" as const,
      severity: "serious" as const,
      confidence: "high" as const,
      reason: "Missing alt",
      location: sourceLoc({
        filePath: "Hero.tsx",
        line: 1,
        snippet: '<img src="/hero.png" />',
      }),
      fix: null,
    };

    reconcileControlFindings({
      rows,
      project,
      control: {
        id: "ctl-img-alt",
        frameworkId: "rgaa",
        code: "RGAA 1.1",
        secondaryCode: "WCAG 1.1.1",
        title: "Images",
        description: "Images have text alternatives",
        checkId: "img-alt",
      },
      assessmentId: "a1",
      rootPath: "/tmp",
      rawForControl: [raw],
      openFindings: rows.findings.filter(
        (finding) => finding.status === "open",
      ),
      dismissedFindings: rows.findings.filter(
        (finding) => finding.status === "dismissed",
      ),
      scopedFileSet: null,
      runtimeRan: false,
      onFindingResolved: () => {},
    });

    // Still matched and open — but assessmentId stays write-once so steady
    // runs are true no-ops for the persistence layer.
    expect(open.status).toBe("open");
    expect(open.assessmentId).toBe("a0");
    expect(rows.findings).toHaveLength(1);
  });

  it("collapses duplicate DOM raw hits onto one open finding in a single pass", () => {
    const rows = emptyRows();
    const raw = {
      checkId: "color-contrast" as const,
      kind: "violation" as const,
      severity: "serious" as const,
      confidence: "high" as const,
      reason: "Low contrast",
      location: {
        kind: "dom" as const,
        url: "https://app.example/",
        selector: ".badge:nth-child(2)",
        snippet: '<span class="badge">JS</span>',
      },
      fix: null,
      analyzerId: "axe" as const,
      analyzerRuleId: "color-contrast",
    };

    reconcileControlFindings({
      rows,
      project,
      control: {
        id: "ctl-contrast",
        frameworkId: "rgaa",
        code: "RGAA 3.2",
        secondaryCode: "WCAG 1.4.3",
        title: "Contrast",
        description: "Contrast of text",
        checkId: "color-contrast",
      },
      assessmentId: "a1",
      rootPath: "/tmp",
      rawForControl: [raw, { ...raw }, { ...raw }],
      openFindings: rows.findings.filter(
        (finding) => finding.status === "open",
      ),
      dismissedFindings: rows.findings.filter(
        (finding) => finding.status === "dismissed",
      ),
      scopedFileSet: null,
      runtimeRan: true,
      onFindingResolved: () => {},
    });

    expect(
      rows.findings.filter((finding) => finding.status === "open"),
    ).toHaveLength(1);
  });
});

describe("reconcileControlFindings on an open finding", () => {
  it("takes the new explanation when the finding is seen again", () => {
    const location = sourceLoc({
      filePath: "Hero.tsx",
      line: 1,
      snippet: '<img src="/hero.png" />',
    });
    const open = testFinding({
      projectId: project.id,
      controlId: "ctl-img-alt",
      reason: "Old explanation",
      location,
    });
    const rows = emptyRows();
    rows.findings.push(open);
    reconcileControlFindings({
      rows,
      project,
      control: {
        id: "ctl-img-alt",
        frameworkId: "rgaa",
        code: "RGAA 1.1",
        secondaryCode: "WCAG 1.1.1",
        title: "Images",
        description: "Images have text alternatives",
        checkId: "img-alt",
      },
      assessmentId: "a1",
      rootPath: "/tmp",
      rawForControl: [
        {
          checkId: "img-alt",
          kind: "violation",
          severity: "serious",
          confidence: "high",
          reason: "New explanation",
          location,
          fix: null,
        },
      ],
      openFindings: [open],
      dismissedFindings: [],
      scopedFileSet: null,
      runtimeRan: false,
      onFindingResolved: () => {},
    });
    expect(rows.findings).toHaveLength(1);
    expect(open.reason).toBe("New explanation");
  });
});

describe("shouldResolveOpenFinding", () => {
  const domFinding = testFinding({
    location: {
      kind: "dom",
      url: "https://preview.example/",
      selector: "button",
      snippet: "<button></button>",
    },
  });

  const sourceFinding = testFinding({
    location: {
      kind: "source",
      filePath: "Hero.tsx",
      line: 1,
      column: 1,
      snippet: "<img />",
      span: { start: 0, end: 7 },
    },
  });

  it("keeps a runtime finding open when its probe failed", () => {
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: null,
        runtimeRan: true,
        probeFailed: true,
      }),
    ).toBe(false);
  });

  it("does not resolve a runtime finding when runtime did not run", () => {
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: null,
        runtimeRan: false,
      }),
    ).toBe(false);
  });

  it("resolves a runtime finding only after a successful runtime audit", () => {
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: null,
        runtimeRan: true,
        runtimeScannedRoutes: new Set(["/"]),
      }),
    ).toBe(true);
  });

  it("keeps a finding open when its page was not audited this run", () => {
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: null,
        runtimeRan: true,
        runtimeScannedRoutes: new Set(["/contact"]),
      }),
    ).toBe(false);
  });

  it("keeps a site-level finding open when site-level checks did not run", () => {
    const finding = testFinding({
      location: {
        kind: "site",
        pages: ["https://preview.example/", "https://preview.example/a"],
        detail: "nav differs",
      },
    });
    const audit = {
      finding,
      scopedFileSet: null,
      runtimeRan: true,
      runtimeScannedRoutes: new Set(["/", "/a"]),
    };
    expect(
      shouldResolveOpenFinding({ ...audit, siteLevelChecksRan: false }),
    ).toBe(false);
    expect(
      shouldResolveOpenFinding({ ...audit, siteLevelChecksRan: true }),
    ).toBe(true);
    expect(
      shouldResolveOpenFinding({
        ...audit,
        siteLevelChecksRan: true,
        runtimeScannedRoutes: new Set(["/", "/b"]),
      }),
    ).toBe(false);
  });

  it("resolves a broken link on a crawled page only when the crawl covered it", () => {
    const finding = testFinding({
      checkId: "broken-link",
      location: {
        kind: "dom",
        url: "https://preview.example/crawled",
        selector: 'a[href="https://preview.example/gone"]',
        snippet: "<a>",
      },
    });
    const audit = { finding, scopedFileSet: null, runtimeRan: true };
    const crawl = {
      truncated: true,
      visited: new Set(["/", "/crawled"]),
      reached: new Set(["/", "/crawled"]),
      skippedByQuota: new Set<string>(),
      read: new Set(["/", "/crawled"]),
      complete: true,
    };
    expect(shouldResolveOpenFinding({ ...audit, linkCrawl: crawl })).toBe(true);
    expect(
      shouldResolveOpenFinding({
        ...audit,
        linkCrawl: { ...crawl, skippedByQuota: new Set(["/gone"]) },
      }),
    ).toBe(false);
    expect(
      shouldResolveOpenFinding({
        ...audit,
        linkCrawl: { ...crawl, read: new Set(["/"]) },
      }),
    ).toBe(false);
    expect(
      shouldResolveOpenFinding({
        ...audit,
        linkCrawl: { ...crawl, truncated: false, read: new Set(["/"]) },
      }),
    ).toBe(false);
  });

  it("closes a link finding as out of scope only when a complete crawl no longer meets its page", () => {
    const finding = testFinding({
      checkId: "broken-link",
      location: {
        kind: "dom",
        url: "https://preview.example/beta",
        selector: 'a[href="https://preview.example/old"]',
        snippet: "<a>",
      },
    });
    const crawl = {
      truncated: false,
      visited: new Set(["/"]),
      reached: new Set(["/"]),
      skippedByQuota: new Set<string>(),
      read: new Set(["/"]),
      complete: true,
    };
    const routes = new Set(["/"]);
    expect(isRouteOutOfScope(finding, routes, crawl)).toBe(true);
    expect(isRouteOutOfScope(finding, routes)).toBe(false);
    expect(
      isRouteOutOfScope(finding, routes, { ...crawl, truncated: true }),
    ).toBe(false);
    // The page answered an error: it exists, nobody read its links.
    expect(
      isRouteOutOfScope(finding, routes, {
        ...crawl,
        visited: new Set(["/", "/beta"]),
      }),
    ).toBe(false);
    expect(isRouteOutOfScope(finding, new Set(["/", "/beta"]), crawl)).toBe(
      false,
    );
  });

  it("needs the rendered page to resolve a missing fragment target", () => {
    const finding = testFinding({
      checkId: "broken-link",
      location: {
        kind: "dom",
        url: "https://preview.example/",
        selector: 'a[href="#gone"]',
        snippet: "<a>",
      },
    });
    const audit = {
      finding,
      scopedFileSet: null,
      runtimeRan: true,
      linkCrawl: {
        truncated: false,
        visited: new Set(["/"]),
        reached: new Set(["/"]),
        skippedByQuota: new Set<string>(),
        read: new Set(["/"]),
        complete: true,
      },
    };
    expect(
      shouldResolveOpenFinding({
        ...audit,
        runtimeScannedRoutes: new Set(["/"]),
      }),
    ).toBe(true);
    expect(
      shouldResolveOpenFinding({
        ...audit,
        runtimeScannedRoutes: new Set(["/"]),
        runtimeFailedRoutes: new Set(["/"]),
      }),
    ).toBe(false);
  });

  it("lets an untied audit close findings it reported for the same origin only", () => {
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: null,
        runtimeRan: false,
        runtimeScannedRoutes: new Set(["/"]),
        untiedRuntimeOrigin: "https://preview.example",
      }),
    ).toBe(true);
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: null,
        runtimeRan: false,
        untiedRuntimeOrigin: "https://other.example",
      }),
    ).toBe(false);
  });

  it("never resolves a finding on a route the runtime scan failed", () => {
    // Partial run: `/` rendered, `/checkout` timed out. The failed page proves
    // nothing about the finding it used to report.
    expect(
      shouldResolveOpenFinding({
        finding: testFinding({
          location: {
            kind: "dom",
            url: "https://preview.example/checkout",
            selector: "button",
            snippet: "<button></button>",
          },
        }),
        scopedFileSet: null,
        runtimeRan: false,
        runtimeScannedRoutes: new Set(["/"]),
        runtimeFailedRoutes: new Set(["/checkout"]),
      }),
    ).toBe(false);
    // The page that did render still resolves normally.
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: null,
        runtimeRan: false,
        runtimeScannedRoutes: new Set(["/"]),
        runtimeFailedRoutes: new Set(["/checkout"]),
      }),
    ).toBe(true);
  });

  it("never resolves across origins on an untied audit", () => {
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: null,
        runtimeRan: false,
        runtimeScannedRoutes: new Set(["/"]),
        untiedRuntimeOrigin: "https://other.example",
      }),
    ).toBe(false);
  });

  it("keeps a source finding outside the scoped file set", () => {
    expect(
      shouldResolveOpenFinding({
        finding: sourceFinding,
        scopedFileSet: new Set(["Other.tsx"]),
        runtimeRan: false,
      }),
    ).toBe(false);
  });

  it("resolves a source finding in the scoped file set", () => {
    expect(
      shouldResolveOpenFinding({
        finding: sourceFinding,
        scopedFileSet: new Set(["Hero.tsx"]),
        runtimeRan: false,
      }),
    ).toBe(true);
  });

  it("ignores the file scope for a finding outside the source", () => {
    expect(
      shouldResolveOpenFinding({
        finding: domFinding,
        scopedFileSet: new Set(["Other.tsx"]),
        runtimeRan: true,
        runtimeScannedRoutes: new Set(["/"]),
      }),
    ).toBe(true);
  });
});

describe("sameInstance", () => {
  it("matches by snippet when lines differ", () => {
    expect(
      sameInstance(
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 10,
            snippet: '<img src="x" />',
          }),
        },
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 99,
            snippet: '<img src="x" />',
          }),
        },
      ),
    ).toBe(true);
  });

  it("does not match by line alone when both snippets are present", () => {
    expect(
      sameInstance(
        {
          location: sourceLoc({ filePath: "App.tsx", line: 4, snippet: "old" }),
        },
        {
          location: sourceLoc({ filePath: "App.tsx", line: 4, snippet: "new" }),
        },
      ),
    ).toBe(false);
  });

  it("does not match a moved snippet whose text changed", () => {
    expect(
      sameInstance(
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 4,
            snippet: '<img src="x" />',
          }),
        },
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 20,
            snippet: '<img src="x" alt="moved" />',
          }),
        },
      ),
    ).toBe(false);
  });

  it("falls back to line when both snippets are empty", () => {
    expect(
      sameInstance(
        { location: sourceLoc({ filePath: "App.tsx", line: 4, snippet: "" }) },
        { location: sourceLoc({ filePath: "App.tsx", line: 4, snippet: "" }) },
      ),
    ).toBe(true);
    expect(
      sameInstance(
        { location: sourceLoc({ filePath: "App.tsx", line: 4, snippet: "" }) },
        { location: sourceLoc({ filePath: "App.tsx", line: 9, snippet: "" }) },
      ),
    ).toBe(false);
  });

  it("falls back to line when only one snippet is empty", () => {
    expect(
      sameInstance(
        { location: sourceLoc({ filePath: "App.tsx", line: 4, snippet: "" }) },
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 4,
            snippet: '<img src="x" />',
          }),
        },
      ),
    ).toBe(true);
    expect(
      sameInstance(
        {
          location: sourceLoc({ filePath: "App.tsx", line: 4, snippet: "  " }),
        },
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 9,
            snippet: '<img src="x" />',
          }),
        },
      ),
    ).toBe(false);
  });

  it("rejects different files", () => {
    expect(
      sameInstance(
        { location: sourceLoc({ filePath: "A.tsx", line: 1, snippet: "x" }) },
        { location: sourceLoc({ filePath: "B.tsx", line: 1, snippet: "x" }) },
      ),
    ).toBe(false);
  });

  it("matches across formatting-only changes (reflow, indentation, CRLF)", () => {
    expect(
      sameInstance(
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 4,
            snippet: '<img src="x" />',
          }),
        },
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 20,
            snippet: '<img\r\n    src="x"\r\n  />',
          }),
        },
      ),
    ).toBe(true);
  });

  it("stays case-sensitive on normalized snippets", () => {
    expect(
      sameInstance(
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 4,
            snippet: '<img src="x" />',
          }),
        },
        {
          location: sourceLoc({
            filePath: "App.tsx",
            line: 4,
            snippet: '<IMG src="x" />',
          }),
        },
      ),
    ).toBe(false);
  });

  it("matches DOM findings by url and selector", () => {
    expect(
      sameInstance(
        {
          location: {
            kind: "dom",
            url: "https://x.test/",
            selector: "#email",
            snippet: "<input>",
          },
        },
        {
          location: {
            kind: "dom",
            url: "https://x.test/",
            selector: "#email",
            snippet: "<input id=email>",
          },
        },
      ),
    ).toBe(true);
  });

  it("does not match distinct DOM nodes that share a snippet", () => {
    expect(
      sameInstance(
        {
          location: {
            kind: "dom",
            url: "https://x.test/",
            selector: "#a",
            snippet: '<span class="muted">Ok</span>',
          },
        },
        {
          location: {
            kind: "dom",
            url: "https://x.test/",
            selector: "#b",
            snippet: '<span class="muted">Ok</span>',
          },
        },
      ),
    ).toBe(false);
  });

  it("falls back to snippet when a DOM selector is unknown", () => {
    expect(
      sameInstance(
        {
          location: {
            kind: "dom",
            url: "https://x.test/",
            selector: "(unknown)",
            snippet: "<button>Save</button>",
          },
        },
        {
          location: {
            kind: "dom",
            url: "https://x.test/",
            selector: "(unknown)",
            snippet: "<button>Save</button>",
          },
        },
      ),
    ).toBe(true);
  });

  it("does not match DOM findings recorded on another URL", () => {
    expect(
      sameInstance(
        {
          location: {
            kind: "dom",
            url: "https://x.test/",
            selector: "#a",
            snippet: "<a>",
          },
        },
        {
          location: {
            kind: "dom",
            url: "https://x.test/about",
            selector: "#a",
            snippet: "<a>",
          },
        },
      ),
    ).toBe(false);
  });

  it("compares site findings by detail and rendered page list", () => {
    const site = (detail: string, pages: string[]) => ({
      location: { kind: "site" as const, detail, pages },
    });

    expect(
      sameInstance(
        site("broken-link", ["/", "/a"]),
        site("broken-link", ["/", "/a"]),
      ),
    ).toBe(true);
    expect(
      sameInstance(
        site("broken-link", ["/", "/a"]),
        site("broken-link", ["/a", "/"]),
      ),
    ).toBe(false);
    expect(sameInstance(site("broken-link", ["/"]), site("other", ["/"]))).toBe(
      false,
    );
  });

  it("never matches across location kinds", () => {
    expect(
      sameInstance(
        { location: sourceLoc({ filePath: "A.tsx", line: 1, snippet: "<a>" }) },
        {
          location: {
            kind: "dom",
            url: "https://x.test/",
            selector: "a",
            snippet: "<a>",
          },
        },
      ),
    ).toBe(false);
  });
});

describe("mergeFix", () => {
  const fresh: ProposedFix = {
    kind: "insert_attribute",
    attribute: "alt",
    value: "scanned",
    editable: true,
    span: { start: 1, end: 2 },
  };

  it("preserves an editable human-edited attribute value", () => {
    const existing: ProposedFix = {
      kind: "insert_attribute",
      attribute: "alt",
      value: "human",
      editable: true,
      span: { start: 0, end: 1 },
    };
    expect(mergeFix(existing, fresh)).toEqual({ ...fresh, value: "human" });
  });

  it("returns the fresh fix when the existing value is not editable", () => {
    const existing: ProposedFix = {
      kind: "insert_attribute",
      attribute: "alt",
      value: "human",
      editable: false,
      span: { start: 0, end: 1 },
    };
    expect(mergeFix(existing, fresh)).toEqual(fresh);
  });

  it("returns the fresh fix when either side is null", () => {
    expect(mergeFix(null, fresh)).toEqual(fresh);
    expect(mergeFix(fresh, null)).toBeNull();
  });
});

describe("buildSuggestion", () => {
  it("returns null when there is no fix", () => {
    expect(
      buildSuggestion("/tmp", {
        location: sourceLoc({ filePath: "App.tsx", line: 1, snippet: "x" }),
        fix: null,
      }),
    ).toBeNull();
  });

  it("returns null for a finding outside the source", () => {
    expect(
      buildSuggestion("/tmp", {
        location: {
          kind: "dom",
          url: "https://x.test/",
          selector: "#a",
          snippet: "<a>",
        },
        fix: {
          kind: "insert_attribute",
          attribute: "alt",
          value: "X",
          editable: true,
          span: { start: 0, end: 0 },
        },
      }),
    ).toBeNull();
  });

  it("reuses the per-run file text cache", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suggest-cache-"));
    tempDirs.push(root);
    const filePath = "App.tsx";
    const absolute = path.join(root, filePath);
    fs.writeFileSync(absolute, '<img src="/x.png" />\n', "utf8");
    const raw = {
      location: sourceLoc({
        filePath,
        line: 1,
        snippet: '<img src="/x.png" />',
        span: { start: 0, end: 20 },
      }),
      fix: {
        kind: "insert_attribute" as const,
        attribute: "alt",
        value: "",
        editable: true,
        span: { start: 4, end: 4 },
      },
    };
    const cache = new Map<string, string>();

    expect(buildSuggestion(root, raw, cache)).not.toBeNull();
    // The second call must not touch the filesystem again.
    fs.rmSync(absolute);
    expect(buildSuggestion(root, raw, cache)).not.toBeNull();
  });

  it("builds a deterministic suggestion from the current file text", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suggest-"));
    tempDirs.push(root);
    const filePath = "App.tsx";
    fs.writeFileSync(
      path.join(root, filePath),
      '<img src="/x.png" />\n',
      "utf8",
    );

    const suggestion = buildSuggestion(root, {
      location: sourceLoc({
        filePath,
        line: 1,
        snippet: '<img src="/x.png" />',
        span: { start: 0, end: 20 },
      }),
      fix: {
        kind: "insert_attribute",
        attribute: "alt",
        value: "",
        editable: true,
        span: { start: 4, end: 4 },
      },
    });

    expect(suggestion).not.toBeNull();
    expect(suggestion?.provenance).toBe("deterministic");
    expect(suggestion?.confidence).toBe("high");
    expect(suggestion?.description.length).toBeGreaterThan(0);
    expect(suggestion?.proposedSnippet).toContain("alt");
  });
});

describe("locateFindingInProject", () => {
  it("re-locates a stored span that drifted after the finding was recorded", () => {
    const filePath = "Hero.tsx";
    const original = `export const Hero = () => <button></button>;\n`;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "locate-"));
    tempDirs.push(root);

    const [raw] = buttonNameCheck.run(parseSource(filePath, original));
    if (!raw) throw new Error("expected a button-name finding");

    // Prepend lines: the stored span offsets no longer point at the element.
    fs.writeFileSync(path.join(root, filePath), `/* banner */\n\n${original}`);
    const match = locateFindingInProject(root, {
      checkId: raw.checkId,
      location: raw.location,
    });

    expect(match?.location.kind).toBe("source");
    if (match?.location.kind !== "source" || raw.location.kind !== "source") {
      throw new Error("expected source locations");
    }
    expect(match.location.span.start).not.toBe(raw.location.span.start);
    expect(mergeFix(raw.fix, match.fix)).toBeTruthy();
  });

  it("ignores a finding that is not a source finding", () => {
    expect(
      locateFindingInProject("/tmp", {
        checkId: "img-alt",
        location: {
          kind: "dom",
          url: "https://x.test/",
          selector: "img",
          snippet: "<img>",
        },
      }),
    ).toBeUndefined();
  });

  it("returns undefined once the element is gone from the file", () => {
    const filePath = "Gone.tsx";
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "locate-gone-"));
    tempDirs.push(root);
    fs.writeFileSync(
      path.join(root, filePath),
      "export const Gone = () => <button></button>;\n",
    );
    const [raw] = buttonNameCheck.run(
      parseSource(filePath, "export const Gone = () => <button></button>;\n"),
    );
    if (!raw) throw new Error("expected a button-name finding");
    fs.writeFileSync(
      path.join(root, filePath),
      "export const Gone = () => <button>Save</button>;\n",
      "utf8",
    );

    expect(
      locateFindingInProject(root, {
        checkId: raw.checkId,
        location: raw.location,
      }),
    ).toBeUndefined();
  });

  it("falls back to the line when the stored finding has no snippet", () => {
    const filePath = "NoSnippet.tsx";
    const source = "export const NoSnippet = () => <button></button>;\n";
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "locate-line-"));
    tempDirs.push(root);
    fs.writeFileSync(path.join(root, filePath), source);
    const [raw] = buttonNameCheck.run(parseSource(filePath, source));
    if (!raw?.location || raw.location.kind !== "source") {
      throw new Error("expected a source button-name finding");
    }

    const match = locateFindingInProject(root, {
      checkId: raw.checkId,
      location: { ...raw.location, snippet: "  " },
    });

    expect(match?.checkId).toBe(raw.checkId);
  });
});
