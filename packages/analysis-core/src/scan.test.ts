import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  downgradeInferredFinding,
  scanChangedFiles,
  scanFile,
  scanProject,
  unparsedSourceFiles,
} from "./scan";

const tempDirs: string[] = [];

function makeTempTree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scan-"));
  tempDirs.push(root);
  for (const [relative, contents] of Object.entries(files)) {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  }
  return root;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("scanFile", () => {
  it("returns findings for a JSX file with a known violation", () => {
    const root = makeTempTree({
      "Hero.tsx": "export const Hero = () => <img src='/x.png' />;",
    });
    const findings = scanFile(root, "Hero.tsx");
    expect(findings.some((finding) => finding.checkId === "img-alt")).toBe(
      true,
    );
  });

  it("returns no findings when the file is missing or escapes the root", () => {
    const root = makeTempTree({
      "ok.tsx": "export const Ok = () => <p>Hi</p>;",
    });
    expect(scanFile(root, "missing.tsx")).toEqual([]);
    expect(scanFile(root, "../outside.tsx")).toEqual([]);
  });
});

describe("scanProject", () => {
  it("scans every JSX file and reports a full scan", () => {
    const root = makeTempTree({
      "src/Hero.tsx": "export const Hero = () => <img src='/x.png' />;",
      "src/util.ts": "export const x = 1;",
      "README.md": "# demo",
    });
    const result = scanProject(root);
    expect(result.scanMode).toBe("full");
    expect(result.filesScanned).toBe(1);
    expect(
      result.findings.some((finding) => finding.checkId === "img-alt"),
    ).toBe(true);
  });
});

describe("scanChangedFiles", () => {
  it("scans only existing JSX paths and skips deleted or non-JSX files", () => {
    const root = makeTempTree({
      "src/Hero.tsx": "export const Hero = () => <img src='/x.png' />;",
      "src/ok.tsx": "export const Ok = () => <p>Hi</p>;",
    });
    const result = scanChangedFiles(root, [
      "src/Hero.tsx",
      "src/deleted.tsx",
      "src/util.ts",
      "../escape.tsx",
      "src/Hero.tsx",
    ]);
    expect(result.scanMode).toBe("scoped");
    expect(result.filesScanned).toBe(1);
    expect(
      result.findings.some((finding) => finding.checkId === "img-alt"),
    ).toBe(true);
  });
});

describe("downgradeInferredFinding", () => {
  const finding = (checkId: string, kind: "violation" | "warning") =>
    ({
      checkId,
      kind,
      severity: "serious",
      confidence: "high",
      reason: "x",
      location: { kind: "source", filePath: "a.tsx", line: 1, column: 1 },
      fix: null,
    }) as never;

  it("turns a heuristic check's violation into a warning", () => {
    const result = downgradeInferredFinding(
      finding("media-controls-present", "violation"),
    );
    expect(result.kind).toBe("warning");
  });

  it("leaves deterministic checks untouched", () => {
    expect(downgradeInferredFinding(finding("img-alt", "violation")).kind).toBe(
      "violation",
    );
  });

  it("never emits a violation from a heuristic check on real source", () => {
    const root = makeTempTree({
      "Video.tsx":
        'export const V = () => <div><video src="a.mp4" /><table><tr><td>1</td></tr><tr><td>2</td></tr></table></div>;',
    });
    const kinds = scanFile(root, "Video.tsx")
      .filter((f) => f.checkId === "media-controls-present")
      .map((f) => f.kind);
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds).not.toContain("violation");
  });
});

describe("unparsedSourceFiles", () => {
  it("names the files a parser gave up on, not the ones it read", () => {
    const root = makeTempTree({
      "ok.tsx": "export const Ok = () => <p>Hi</p>;",
      "src/bad.tsx": "export const Bad = () => { const x = ; return <img /> };",
    });
    expect(unparsedSourceFiles(root)).toEqual([path.join("src", "bad.tsx")]);
  });
});
