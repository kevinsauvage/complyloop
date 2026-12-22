import fs from "node:fs";
import path from "node:path";

import {
  HEURISTIC_RUNTIME_DOWNGRADE,
  isAdvisoryCheck,
  isHeuristicCheck,
} from "./check-authority.ts";
import { allChecks } from "./checks/registry.ts";
import { lintJsxA11y, parsesForJsxA11y } from "./jsx-a11y-scan.ts";
import { hasSyntaxError, parseSource } from "./parse.ts";
import { listSourceFiles } from "./source-files.ts";
import type { RawFinding } from "./types.ts";
import { resolveInside } from "./workspace-path.ts";

export interface ScanResult {
  findings: RawFinding[];
  filesScanned: number;
  scanMode: "full" | "scoped";
}

function resolveExistingFile(
  rootPath: string,
  filePath: string,
): string | null {
  try {
    const absolute = resolveInside(rootPath, filePath);
    return fs.existsSync(absolute) ? absolute : null;
  } catch {
    return null;
  }
}

export function scanFile(rootPath: string, filePath: string): RawFinding[] {
  const absolute = resolveExistingFile(rootPath, filePath);
  if (!absolute) return [];
  const text = fs.readFileSync(absolute, "utf8");
  const parsed = parseSource(filePath, text);
  return [
    ...allChecks.flatMap((check) => check.run(parsed)),
    ...lintJsxA11y(parsed),
  ].map(downgradeInferredFinding);
}

/** Inference never asserts a violation: a person confirms (same rule as the runtime adapters). */
export function downgradeInferredFinding(finding: RawFinding): RawFinding {
  if (
    finding.kind !== "violation" ||
    !(isHeuristicCheck(finding.checkId) || isAdvisoryCheck(finding.checkId))
  ) {
    return finding;
  }
  return {
    ...finding,
    kind: HEURISTIC_RUNTIME_DOWNGRADE.kind,
    severity: HEURISTIC_RUNTIME_DOWNGRADE.severity,
  };
}

/**
 * Files either parser gives up on: finding nothing there proves nothing. Read on every run,
 * scoped and reused ones included, because the file stays broken until someone fixes it.
 */
export function unparsedSourceFiles(rootPath: string): string[] {
  return listSourceFiles(rootPath, "jsx")
    .filter((absolutePath) => {
      const text = fs.readFileSync(absolutePath, "utf8");
      return (
        hasSyntaxError(parseSource(absolutePath, text)) ||
        !parsesForJsxA11y(text)
      );
    })
    .map((absolutePath) => path.relative(rootPath, absolutePath));
}

export function scanProject(rootPath: string): ScanResult {
  const absolutePaths = listSourceFiles(rootPath, "jsx");
  const findings = absolutePaths.flatMap((absolutePath) =>
    scanFile(rootPath, path.relative(rootPath, absolutePath)),
  );
  return {
    findings,
    filesScanned: absolutePaths.length,
    scanMode: "full",
  };
}

export function scanChangedFiles(
  rootPath: string,
  relativePaths: ReadonlyArray<string>,
): ScanResult {
  const jsxPaths = [
    ...new Set(
      relativePaths.filter((filePath) => /\.(tsx|jsx)$/i.test(filePath)),
    ),
  ].sort();
  const findings = jsxPaths.flatMap((filePath) => scanFile(rootPath, filePath));
  const existing = jsxPaths.filter(
    (filePath) => resolveExistingFile(rootPath, filePath) !== null,
  );
  return {
    findings,
    filesScanned: existing.length,
    scanMode: "scoped",
  };
}
