import { explicitRoles, isDecorativeOrHidden } from "../../a11y-aria.ts";
import type { CheckId } from "../../check-registry.ts";
import {
  contentName,
  hasAriaName,
  hasTextContent,
  isPropSpreadingHost,
  jsxElementOf,
  type JsxTagNode,
  locationOf,
  spanOf,
  stringAttribute,
  tagNameOf,
  visitJsxTags,
} from "../../parse.ts";
import type { AccessibilityCheck, RawFinding } from "../../types.ts";
import { descendantTags, isInsideNamingHost } from "../heuristic-utils.ts";

interface NamedElementConfig {
  id: string;
  reason: string;
  severity: RawFinding["severity"];
}

function namedElementFinding(
  source: import("../../parse.ts").ParsedSource,
  node: JsxTagNode,
  config: NamedElementConfig & { id: CheckId },
): RawFinding | null {
  if (isPropSpreadingHost(node)) return null;
  if (hasAriaName(node)) return null;
  const element = jsxElementOf(node);
  const name = element ? contentName(element) : "unnamed";
  if (name === "named") return null;
  const unknown = name === "unknown";
  return {
    checkId: config.id,
    kind: unknown ? "warning" : "violation",
    severity: config.severity,
    confidence: unknown ? "low" : "high",
    reason: unknown
      ? `The only content of <${tagNameOf(node)}> is a component, so the code does not show whether it has an accessible name.`
      : config.reason,
    location: locationOf(source, node),
    fix: null,
  };
}

function hasTitleChild(node: JsxTagNode): boolean {
  const element = jsxElementOf(node);
  if (!element) return false;
  return descendantTags(element).some((tag) => {
    if (tagNameOf(tag) !== "title") return false;
    const titleElement = jsxElementOf(tag);
    return titleElement ? hasTextContent(titleElement) : false;
  });
}

function isDialog(node: JsxTagNode): boolean {
  if (tagNameOf(node) === "dialog") return true;
  const value = stringAttribute(node, "role");
  return value === "dialog" || value === "alertdialog";
}

export const svgNameCheck: AccessibilityCheck = {
  id: "svg-name",
  run(source) {
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      if (tagNameOf(node) !== "svg") return;
      if (isDecorativeOrHidden(node)) return;
      if (isInsideNamingHost(node)) return;
      if (hasAriaName(node) || hasTitleChild(node)) {
        if (explicitRoles(node).includes("img")) return;
        findings.push({
          checkId: "svg-name",
          kind: "violation",
          severity: "serious",
          confidence: "high",
          reason:
            'Standalone <svg> that conveys information must set role="img" (RGAA 1.1.5).',
          location: locationOf(source, node),
          fix: null,
        });
        return;
      }
      const finding = namedElementFinding(source, node, {
        id: "svg-name",
        reason:
          "Standalone <svg> has no accessible name (title, aria-label, or aria-labelledby) and is not marked decorative.",
        severity: "serious",
      });
      if (finding) findings.push(finding);
    });
    return findings;
  },
};

export const buttonNameCheck: AccessibilityCheck = {
  id: "button-name",
  run(source) {
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      if (tagNameOf(node) !== "button") return;
      const finding = namedElementFinding(source, node, {
        id: "button-name",
        severity: "critical",
        reason:
          "<button> has no text content and no aria-label, so screen reader users hear only \u201cbutton\u201d with no clue what it does.",
      });
      if (!finding) return;
      findings.push({
        ...finding,
        fix: {
          kind: "insert_attribute",
          attribute: "aria-label",
          value: "Describe this action",
          editable: true,
          span: spanOf(node, source.sourceFile),
        },
      });
    });
    return findings;
  },
};

export const tabNameCheck: AccessibilityCheck = {
  id: "tab-name",
  run(source) {
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      if (stringAttribute(node, "role") !== "tab") return;
      const finding = namedElementFinding(source, node, {
        id: "tab-name",
        reason:
          'role="tab" has no accessible name, so keyboard and screen reader users cannot tell the tabs apart.',
        severity: "serious",
      });
      if (finding) findings.push(finding);
    });
    return findings;
  },
};

export const summaryNameCheck: AccessibilityCheck = {
  id: "summary-name",
  run(source) {
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      if (tagNameOf(node) !== "summary") return;
      const finding = namedElementFinding(source, node, {
        id: "summary-name",
        reason:
          "<summary> has no accessible name, so disclosure controls are announced without a label.",
        severity: "serious",
      });
      if (finding) findings.push(finding);
    });
    return findings;
  },
};

export const dialogNameCheck: AccessibilityCheck = {
  id: "dialog-name",
  run(source) {
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      if (!isDialog(node)) return;
      if (isPropSpreadingHost(node)) return;
      if (hasAriaName(node)) return;
      findings.push({
        checkId: "dialog-name",
        kind: "violation",
        severity: "serious",
        confidence: "high",
        reason:
          "Dialog has no accessible name (aria-label, aria-labelledby, or title), so screen reader users hear only \u201cdialog\u201d with no title.",
        location: locationOf(source, node),
        fix: null,
      });
    });
    return findings;
  },
};
