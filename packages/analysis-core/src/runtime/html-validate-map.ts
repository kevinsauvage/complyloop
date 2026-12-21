import type { CheckId } from "../check-registry.ts";

/**
 * Narrow by design: RGAA 8.2 validity and 10.1 presentational markup, plus `no-dup-id`.
 * An unmapped rule is never emitted: a finding with no control is invisible.
 */
const HTML_VALIDATE_TO_CHECK: Record<string, CheckId> = {
  "element-permitted-content": "markup-nesting",
  "element-permitted-order": "markup-nesting",
  "close-order": "markup-nesting",
  "no-implicit-close": "markup-nesting",
  "no-dup-attr": "markup-nesting",
  "no-dup-id": "duplicate-id",
  "no-deprecated-attr": "css-for-presentation",
  deprecated: "css-for-presentation",
};

export function checkIdForHtmlValidateRule(
  ruleId: string,
): CheckId | undefined {
  return HTML_VALIDATE_TO_CHECK[ruleId];
}

export function htmlValidateMappedCheckIds(): CheckId[] {
  return [...new Set(Object.values(HTML_VALIDATE_TO_CHECK))];
}

export const HTML_VALIDATE_TO_CHECK_RULE_IDS = Object.keys(
  HTML_VALIDATE_TO_CHECK,
);
