import type {
  Confidence,
  ExplanationProvenance,
  FindingKind,
  Severity,
} from "./statuses.ts";

/** Which analyzer produced an observation (finer than `engine`). */
export type AnalyzerId =
  | "ast"
  | "jsx-a11y"
  | "axe"
  | "html-validate"
  | "playwright-custom"
  | "site-level"
  | "linkinator"
  | "human-review";

export interface AnalyzerContribution {
  analyzerId: AnalyzerId;
  analyzerRuleId?: string;
  analyzerVersion?: string;
}

export interface Span {
  start: number;
  end: number;
}

/** Source-file location from AST analysis (CI / auto-fixable defects). */
export interface SourceLocation {
  kind: "source";
  filePath: string;
  line: number;
  column: number;
  snippet: string;
  /** Character span of the offending JSX element in the source file. */
  span: Span;
}

/**
 * Rendered-DOM location from a runtime (browser) audit.
 * Source of truth for composition-sensitive a11y rules when a live site URL is set.
 */
export interface DomLocation {
  kind: "dom";
  /** Absolute page URL that was audited. */
  url: string;
  /** Primary CSS/selector target from the audit engine. */
  selector: string;
  /** HTML snippet of the failing node. */
  snippet: string;
  /** Human-readable element identity, e.g. link “Contact”. */
  elementLabel?: string;
  /** Extra runtime context (e.g. what covers the focused control). */
  context?: string;
}

/** Cross-page observation from a multi-route runtime audit. */
export interface SiteLocation {
  kind: "site";
  pages: string[];
  detail: string;
}

/** Where a finding was observed — source AST, rendered DOM, or site-wide. */
export type FindingLocation = SourceLocation | DomLocation | SiteLocation;

/** Which analysis engine produced a finding (`analyzerId` is finer-grained). */
export type AssessmentEngine = "ast" | "runtime";

/** Single source for analyzer → engine bucket + dedupe priority. */
export const ANALYZER_META: Record<
  AnalyzerId,
  { engine: AssessmentEngine; priority: number }
> = {
  axe: { engine: "runtime", priority: 0 },
  "html-validate": { engine: "runtime", priority: 1 },
  "playwright-custom": { engine: "runtime", priority: 2 },
  "site-level": { engine: "runtime", priority: 3 },
  linkinator: { engine: "runtime", priority: 4 },
  "human-review": { engine: "runtime", priority: 7 },
  ast: { engine: "ast", priority: 5 },
  "jsx-a11y": { engine: "ast", priority: 6 },
};

/** Coarse engine bucket derived from the analyzer that produced the finding. */
export function engineFromAnalyzer(
  analyzerId: AnalyzerId | undefined,
): AssessmentEngine {
  if (analyzerId === undefined) return "ast";
  const meta: { engine: AssessmentEngine; priority: number } | undefined =
    ANALYZER_META[analyzerId];
  if (!meta) {
    throw new Error(`Unhandled analyzer: ${analyzerId as string}`);
  }
  return meta.engine;
}

/** Engine bucket for a finding, derived from the analyzer that produced it. */
export function engineFor(finding: {
  analyzerId?: AnalyzerId;
}): AssessmentEngine {
  return engineFromAnalyzer(finding.analyzerId);
}

/** Which analysis engines contributed to an assessment run (derived from runtime scan). */
export interface AssessmentEngines {
  /** AST scan always runs. */
  ast: true;
  runtime: boolean;
  runtimePagesScanned?: number;
  /**
   * Commit the audited deployment was serving, when known (set by
   * `deployment_status` runs). Absent for a static URL: "not tied to a commit".
   */
  runtimeAuditedSha?: string;
  /**
   * True only when `runtimeAuditedSha` equals the scanned commit. Untied runs
   * still report violations but never supersede AST findings, resolve runtime
   * findings, or pass runtime-only checks.
   */
  runtimeTied?: boolean;
  /** Optional runtime passes that ran (empty when runtime did not run). */
  scanFeatures?: readonly (
    "site_level" | "html_validate" | "link_check" | "theme_conditions"
  )[];
  themeConditions?: readonly string[];
  runtimeError?: string;
}

export type ProposedFix =
  | {
      kind: "insert_attribute";
      attribute: string;
      value: string;
      /** True when a human should adjust the value (e.g. alt text) before applying. */
      editable: boolean;
      /** Span of the JSX opening element the attribute is inserted into. */
      span: Span;
    }
  | {
      kind: "replace_attribute_value";
      attribute: string;
      /** Exact source text that replaces the current attribute value. */
      replacementText: string;
      /** Span of the current attribute value expression. */
      span: Span;
    }
  | {
      kind: "remove_attribute";
      attribute: string;
      /** Span of the attribute including leading whitespace. */
      span: Span;
    };

export interface Explanation {
  whyItFailed: string;
  impact: string;
  howToFix: string;
  provenance: ExplanationProvenance;
  /** Present for AI explanations; deterministic baseline may omit or use high. */
  confidence?: Confidence;
  model?: string;
  generatedAt: string;
}

export const DISMISSAL_REASONS = [
  "false_positive",
  "not_applicable",
  "accepted_risk",
] as const;

export interface Dismissal {
  reason: (typeof DISMISSAL_REASONS)[number];
  note: string;
  at: string;
}

export interface RemediationSuggestion {
  description: string;
  /** The offending line as it would look after the fix. */
  proposedSnippet: string;
  provenance: ExplanationProvenance;
  confidence?: Confidence;
  model?: string;
  generatedAt?: string;
}

/**
 * What an analyzer observed. Shared by raw scan output (`RawFinding`) and the
 * stored `Finding`, which adds identity and lifecycle.
 */
export interface FindingObservation {
  kind: FindingKind;
  severity: Severity;
  confidence: Confidence;
  reason: string;
  location: FindingLocation;
  fix: ProposedFix | null;
  /** Analyzer that produced this observation (AST checks default to `ast`). */
  analyzerId?: AnalyzerId;
  /** axe / html-validate / jsx-a11y rule id, or custom probe check id. */
  analyzerRuleId?: string;
  /** Package version of the analyzer when cheap to resolve. */
  analyzerVersion?: string;
  /** What was validated (e.g. live DOM serialization vs source HTML). */
  validationInput?: string;
  /** Rule ids enabled for this validation pass. */
  validationRules?: string[];
  /** Whether a doctype was included in the validated string. */
  doctypeIncludedInInput?: boolean;
  /** Other analyzers merged into this finding during runtime dedupe. */
  contributingAnalyzers?: AnalyzerContribution[];
}
