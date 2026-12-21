import type { CheckId } from "../check-registry.ts";
import type { AnalyzerId } from "../contract/finding-types.ts";
import type { Confidence, Severity } from "../contract/statuses.ts";
import type { RawFinding } from "../types.ts";

export interface RawFindingFromDomInput {
  checkId: CheckId;
  kind: RawFinding["kind"];
  severity: Severity;
  confidence: Confidence;
  reason: string;
  url: string;
  selector: string;
  snippet: string;
  elementLabel?: string;
  context?: string;
  analyzerId: AnalyzerId;
  analyzerRuleId?: string;
  analyzerVersion?: string;
  validationInput?: string;
  validationRules?: string[];
  doctypeIncludedInInput?: boolean;
}

/** jsonb rejects raw U+0000–U+001F; one hostile DOM element must not fail the whole persist. */
function jsonbSafe(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, "");
}

export function rawFindingFromDom(input: RawFindingFromDomInput): RawFinding {
  return {
    checkId: input.checkId,
    kind: input.kind,
    severity: input.severity,
    confidence: input.confidence,
    reason: input.reason,
    location: {
      kind: "dom",
      url: input.url,
      selector: jsonbSafe(input.selector),
      snippet: jsonbSafe(input.snippet),
      elementLabel: input.elementLabel
        ? jsonbSafe(input.elementLabel)
        : undefined,
      context: input.context ? jsonbSafe(input.context) : undefined,
    },
    fix: null,
    analyzerId: input.analyzerId,
    analyzerRuleId: input.analyzerRuleId,
    analyzerVersion: input.analyzerVersion,
    validationInput: input.validationInput,
    validationRules: input.validationRules,
    doctypeIncludedInInput: input.doctypeIncludedInInput,
  };
}
