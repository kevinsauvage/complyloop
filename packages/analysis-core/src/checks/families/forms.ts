import ts from "typescript";

import {
  booleanAttributeValue,
  type ContentName,
  contentName,
  getAttribute,
  hasAriaName,
  hasTextContent,
  humanizeFileName,
  isPropSpreadingHost,
  jsxElementOf,
  type JsxTagNode,
  locationOf,
  spanOf,
  stringAttribute,
  stringValueOf,
  tagNameOf,
  visitJsxElements,
  visitJsxTags,
} from "../../parse.ts";
import {
  CAPTCHA_COMPONENT_HOSTS,
  ERROR_PREVENTION_CONFIRM_DATA_ATTRS,
} from "../../patterns/error-prevention-criteria.ts";
import {
  AGREE_LABEL,
  CAPTCHA_ALTERNATIVE,
  CAPTCHA_TOKEN,
  CONFIRM_LABEL,
  HIGH_RISK,
  matchesMultilingual,
  stripConsentBoilerplate,
} from "../../patterns/multilingual.ts";
import { isObjectRecognitionCaptchaSignal } from "../../patterns/object-recognition-captcha.ts";
import type { AccessibilityCheck, RawFinding } from "../../types.ts";
import { AUTH_AUTOCOMPLETE, isAuthField } from "../auth-field.ts";
import {
  attributeContextOf,
  descendantTags,
  tagNodeOfJsxChild,
  textContentOf,
} from "../heuristic-utils.ts";
import {
  componentOf,
  hasComponentAncestor,
  isComponentTag,
} from "../render-scope.ts";

const UNLABELED_EXEMPT_TYPES = new Set([
  "hidden",
  "submit",
  "reset",
  "button",
  "image",
]);

const LABELED_TAGS = new Set(["input", "select", "textarea"]);

/** Template literals compare by static parts, so `cookie-${name}` ids pair up. */
function idKeyOf(attr: ts.JsxAttribute | undefined): string | undefined {
  if (!attr) return undefined;
  const literal = stringValueOf(attr);
  if (literal) return literal;
  const initializer = attr.initializer;
  if (
    !initializer ||
    !ts.isJsxExpression(initializer) ||
    !initializer.expression
  ) {
    return undefined;
  }
  const expression = initializer.expression;
  if (ts.isNoSubstitutionTemplateLiteral(expression)) return expression.text;
  if (ts.isTemplateExpression(expression)) {
    return (
      expression.head.text +
      expression.templateSpans
        .map((span) => `\${}${span.literal.text}`)
        .join("")
    );
  }
  return undefined;
}

/** Also pairs ids held in a variable (`useId()`), within one component. */
function labelKeyOf(
  node: JsxTagNode,
  attr: ts.JsxAttribute | undefined,
): string | undefined {
  const key = idKeyOf(attr);
  if (key || !attr?.initializer || !ts.isJsxExpression(attr.initializer)) {
    return key;
  }
  const expression = attr.initializer.expression?.getText();
  return expression
    ? `{${expression}}@${componentOf(node).getStart()}`
    : undefined;
}

const LABEL_TAG = /^label$|Label$/;

function collectLabelTargets(sourceFile: ts.SourceFile): Set<string> {
  const targets = new Set<string>();
  visitJsxTags(sourceFile, (node) => {
    if (!LABEL_TAG.test(tagNameOf(node))) return;
    const key = labelKeyOf(node, getAttribute(node, "htmlFor"));
    if (key) targets.add(key);
  });
  return targets;
}

function closestElement(
  node: ts.Node,
  matches: (opening: ts.JsxOpeningElement) => boolean,
): ts.JsxElement | undefined {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isJsxElement(at) && matches(at.openingElement)) return at;
  }
  return undefined;
}

function isInsideNamedLabel(node: JsxTagNode): boolean {
  const label = closestElement(node, (tag) => LABEL_TAG.test(tagNameOf(tag)));
  return (
    label !== undefined &&
    (hasTextContent(label) ||
      descendantTags(label).some((tag) => tag !== node && isComponentTag(tag)))
  );
}

function defaultLabelFor(node: JsxTagNode): string {
  const nameAttr =
    getAttribute(node, "name") ?? getAttribute(node, "placeholder");
  const value = nameAttr ? stringValueOf(nameAttr) : undefined;
  const humanized = value ? humanizeFileName(value) : "";
  return humanized.length > 0 ? humanized : "Describe this field";
}

export const inputLabelCheck: AccessibilityCheck = {
  id: "input-label",
  run(source) {
    const labelTargets = collectLabelTargets(source.sourceFile);
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      const tag = tagNameOf(node);
      if (!LABELED_TAGS.has(tag)) return;
      // Design-system primitives spread props; labels live at call sites.
      if (isPropSpreadingHost(node)) return;

      if (tag === "input") {
        const typeValue = stringAttribute(node, "type");
        if (typeValue && UNLABELED_EXEMPT_TYPES.has(typeValue)) return;
      }

      if (hasAriaName(node) || isInsideNamedLabel(node)) return;

      const id = getAttribute(node, "id");
      const key = labelKeyOf(node, id);
      if (key && labelTargets.has(key)) return;

      const parent = (ts.isJsxOpeningElement(node) ? node.parent : node).parent;
      const unknown =
        (id !== undefined && idKeyOf(id) === undefined) ||
        (ts.isJsxElement(parent) && isComponentTag(parent.openingElement));

      findings.push({
        checkId: "input-label",
        kind: unknown ? "warning" : "violation",
        severity: "serious",
        confidence: unknown ? "low" : "medium",
        reason: unknown
          ? `<${tag}> has no label in this file. Confirm that the component around it, or the one that sets its id, provides one.`
          : `<${tag}> has no associated <label>, aria-label, or aria-labelledby, so users cannot tell what to enter.`,
        location: locationOf(source, node),
        fix: {
          kind: "insert_attribute",
          attribute: "aria-label",
          value: defaultLabelFor(node),
          editable: true,
          span: spanOf(node, source.sourceFile),
        },
      });
    });
    return findings;
  },
};

const FORM_CONTROLS = new Set(["input", "select", "textarea"]);

function isAriaTrue(attr: ReturnType<typeof getAttribute>): boolean {
  const value = booleanAttributeValue(attr);
  return value === true || value === null;
}

function collectStringLiterals(node: ts.Node, into: Set<string>): void {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    for (const id of node.text.split(/\s+/)) {
      if (id) into.add(id);
    }
    return;
  }
  if (ts.isTemplateExpression(node)) {
    for (const span of node.templateSpans) {
      collectStringLiterals(span.expression, into);
    }
    return;
  }
  ts.forEachChild(node, (child) => collectStringLiterals(child, into));
}

function describedByIdsFromAttribute(attr: ts.JsxAttribute): Set<string> {
  const ids = new Set<string>();
  const literal = stringValueOf(attr);
  if (literal) {
    for (const id of literal.split(/\s+/)) {
      if (id) ids.add(id);
    }
    return ids;
  }
  const initializer = attr.initializer;
  if (
    initializer &&
    ts.isJsxExpression(initializer) &&
    initializer.expression
  ) {
    collectStringLiterals(initializer.expression, ids);
  }
  return ids;
}

/**
 * An error id only needs an association when it matches a control declared in this file
 * (not an invisible reCAPTCHA or a form-level summary).
 */
function errorTargetsAControl(
  errorId: string,
  controlKeys: ReadonlySet<string>,
): boolean {
  if (controlKeys.size === 0) return true;
  const base = /^(.+?)[-_]?errors?$/i.exec(errorId)?.[1];
  if (!base || base.includes("${}")) return true;
  return controlKeys.has(base);
}

export const formErrorAssociationCheck: AccessibilityCheck = {
  id: "form-error-association",
  run(source) {
    const findings: RawFinding[] = [];
    const describedByTargets = new Set<string>();

    const controlIds = new Set<string>();
    visitJsxTags(source.sourceFile, (node) => {
      if (FORM_CONTROLS.has(tagNameOf(node).toLowerCase())) {
        const controlId = idKeyOf(getAttribute(node, "id"));
        if (controlId) controlIds.add(controlId);
        const controlName = stringAttribute(node, "name");
        if (controlName) controlIds.add(controlName);
      }
      const describedBy = getAttribute(node, "aria-describedby");
      if (!describedBy) return;
      for (const id of describedByIdsFromAttribute(describedBy)) {
        describedByTargets.add(id);
      }
    });

    visitJsxTags(source.sourceFile, (node) => {
      const tag = tagNameOf(node).toLowerCase();
      if (FORM_CONTROLS.has(tag)) {
        if (isPropSpreadingHost(node)) return;
        const invalid = getAttribute(node, "aria-invalid");
        if (isAriaTrue(invalid) && !getAttribute(node, "aria-describedby")) {
          findings.push({
            checkId: "form-error-association",
            kind: "violation",
            severity: "serious",
            confidence: "medium",
            reason: `<${tag}> is marked aria-invalid but has no aria-describedby linking to an error message.`,
            location: locationOf(source, node),
            fix: null,
          });
        }
      }

      const idValue = idKeyOf(getAttribute(node, "id"));
      if (
        idValue &&
        /error/i.test(idValue) &&
        !describedByTargets.has(idValue) &&
        errorTargetsAControl(idValue, controlIds)
      ) {
        findings.push({
          checkId: "form-error-association",
          kind: "warning",
          severity: "moderate",
          confidence: "low",
          reason: `Element id="${idValue}" looks like an error message but no control references it via aria-describedby.`,
          location: locationOf(source, node),
          fix: null,
        });
      }
    });

    return findings;
  },
};

interface IndexedInput {
  node: JsxTagNode;
  index: number;
  token: string;
}

function isGroupingHost(node: JsxTagNode): boolean {
  if (tagNameOf(node) === "fieldset") return true;
  const value = stringAttribute(node, "role");
  return value === "group" || value === "radiogroup";
}

function isInsideGrouping(node: ts.Node): boolean {
  return closestElement(node, isGroupingHost) !== undefined;
}

/** A component around the fields may render the fieldset itself. */
function ungroupedCertainty(
  node: JsxTagNode,
): Pick<RawFinding, "kind" | "confidence"> {
  return hasComponentAncestor(node)
    ? { kind: "warning", confidence: "low" }
    : { kind: "violation", confidence: "medium" };
}

function siblingIndex(
  node: JsxTagNode,
): { parent: ts.Node; index: number } | null {
  const self = ts.isJsxOpeningElement(node) ? node.parent : node;
  const parent = self.parent;
  if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent)) return null;
  const index = parent.children.indexOf(self);
  if (index < 0) return null;
  return { parent, index };
}

function autocompleteToken(node: JsxTagNode): string | undefined {
  const attr =
    getAttribute(node, "autocomplete") ?? getAttribute(node, "autoComplete");
  const value = attr ? stringValueOf(attr) : undefined;
  return value?.trim().toLowerCase();
}

function identityPair(left: string, right: string): boolean {
  return (
    (left === "given-name" && right === "family-name") ||
    (left === "address-line1" && right === "address-line2")
  );
}

export const fieldGroupingCheck: AccessibilityCheck = {
  id: "field-grouping",
  run(source) {
    const findings: RawFinding[] = [];
    const checkboxGroups = new Map<string, JsxTagNode[]>();
    const indexedInputs = new Map<ts.Node, IndexedInput[]>();

    visitJsxTags(source.sourceFile, (node) => {
      if (tagNameOf(node) !== "input") return;
      if (isInsideGrouping(node)) return;

      const type = stringAttribute(node, "type")?.toLowerCase();
      if (type === "checkbox") {
        const name = stringAttribute(node, "name");
        if (name) {
          const group = checkboxGroups.get(name) ?? [];
          group.push(node);
          checkboxGroups.set(name, group);
        }
      }

      const token = autocompleteToken(node);
      if (!token) return;
      if (
        token !== "given-name" &&
        token !== "family-name" &&
        token !== "address-line1" &&
        token !== "address-line2"
      ) {
        return;
      }
      const indexed = siblingIndex(node);
      if (!indexed) return;
      const inputs = indexedInputs.get(indexed.parent) ?? [];
      inputs.push({ node, index: indexed.index, token });
      indexedInputs.set(indexed.parent, inputs);
    });

    for (const [name, group] of checkboxGroups.entries()) {
      if (group.length < 2) continue;
      const first = group[0];
      if (!first) continue;
      findings.push({
        checkId: "field-grouping",
        ...ungroupedCertainty(first),
        severity: "serious",
        reason: `Checkboxes with name="${name}" are related but not grouped in a fieldset or labelled group.`,
        location: locationOf(source, first),
        fix: null,
      });
    }

    for (const inputs of indexedInputs.values()) {
      const ordered = [...inputs].sort(
        (left, right) => left.index - right.index,
      );
      for (let index = 0; index < ordered.length - 1; index += 1) {
        const left = ordered[index];
        const right = ordered[index + 1];
        if (!left || !right) continue;
        if (!identityPair(left.token, right.token)) continue;
        findings.push({
          checkId: "field-grouping",
          ...ungroupedCertainty(left.node),
          severity: "serious",
          reason:
            "Related identity fields should be grouped in a fieldset or labelled group so users understand they belong together.",
          location: locationOf(source, left.node),
          fix: null,
        });
        break;
      }
    }

    return findings;
  },
};

function legendOf(node: JsxTagNode): ContentName {
  if (hasAriaName(node)) return "named";
  const element = jsxElementOf(node);
  if (!element) return "unnamed";
  const children = element.children.filter(
    (child) => !ts.isJsxText(child) || child.text.trim().length > 0,
  );
  for (const child of children) {
    const tag = tagNodeOfJsxChild(child);
    if (!tag) continue;
    if (isComponentTag(tag) && /legend$/i.test(tagNameOf(tag))) return "named";
    if (tagNameOf(tag) !== "legend") continue;
    if (hasAriaName(tag)) return "named";
    return ts.isJsxElement(child) ? contentName(child) : "unnamed";
  }
  const first = children[0];
  const firstTag = first ? tagNodeOfJsxChild(first) : undefined;
  return (first && ts.isJsxExpression(first)) ||
    (firstTag && isComponentTag(firstTag))
    ? "unknown"
    : "unnamed";
}

export const fieldsetLegendCheck: AccessibilityCheck = {
  id: "fieldset-legend",
  run(source) {
    const findings: RawFinding[] = [];
    const radiosByName = new Map<string, JsxTagNode[]>();

    visitJsxTags(source.sourceFile, (node) => {
      const legend =
        isGroupingHost(node) && !isPropSpreadingHost(node)
          ? legendOf(node)
          : "named";
      if (legend !== "named") {
        const unknown = legend === "unknown";
        findings.push({
          checkId: "fieldset-legend",
          kind: unknown ? "warning" : "violation",
          severity: "serious",
          confidence: unknown ? "low" : "high",
          reason: unknown
            ? "The code does not show whether this field group gets a legend. Confirm that it has one."
            : "Field grouping has no legend or accessible name, so users cannot tell what the grouped fields are for.",
          location: locationOf(source, node),
          fix: null,
        });
      }

      if (tagNameOf(node) !== "input") return;
      const type = stringAttribute(node, "type");
      if (type !== "radio") return;
      const name = stringAttribute(node, "name");
      if (!name) return;
      const group = radiosByName.get(name) ?? [];
      group.push(node);
      radiosByName.set(name, group);
    });

    for (const group of radiosByName.values()) {
      if (group.length < 2) continue;
      if (group.every((node) => isInsideGrouping(node))) continue;
      const first = group[0];
      if (!first) continue;
      const nameAttr = getAttribute(first, "name");
      const nameValue = nameAttr ? stringValueOf(nameAttr) : "radio";
      findings.push({
        checkId: "fieldset-legend",
        ...ungroupedCertainty(first),
        severity: "serious",
        reason: `Radio group name="${nameValue}" is not wrapped in a fieldset or labelled group.`,
        location: locationOf(source, first),
        fix: null,
      });
    }

    return findings;
  },
};

export const optgroupCheck: AccessibilityCheck = {
  id: "optgroup",
  run(source) {
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      if (tagNameOf(node) !== "optgroup") return;
      if (isPropSpreadingHost(node)) return;
      if (hasAriaName(node)) return;

      const label = getAttribute(node, "label");
      if (label) {
        const value = stringValueOf(label);
        if (value === undefined || value.trim().length > 0) return;
      }

      findings.push({
        checkId: "optgroup",
        kind: "violation",
        severity: "serious",
        confidence: "high",
        reason:
          "<optgroup> has no label, so assistive technologies cannot announce the group name.",
        location: locationOf(source, node),
        fix: null,
      });
    });
    return findings;
  },
};

const PURPOSE_TYPES = new Set(["email", "password", "tel"]);

const PURPOSE_NAMES =
  /^(email|username|user[_-]?name|password|given-?name|family-?name|tel|phone|street-?address|postal-?code|zip)$/i;

/** As often about a project, a shop or a repository as about the user. */
const AMBIGUOUS_NAMES = /^(name|address|city|country)$/i;

const SKIP_TYPES = new Set([
  "hidden",
  "checkbox",
  "radio",
  "submit",
  "reset",
  "button",
  "file",
  "image",
  "range",
  "color",
  "search",
]);

function purposeOf(node: JsxTagNode): "user" | "ambiguous" | "none" {
  if (tagNameOf(node) !== "input") return "none";
  const type = stringAttribute(node, "type") ?? "text";
  if (SKIP_TYPES.has(type)) return "none";
  if (PURPOSE_TYPES.has(type)) return "user";
  const nameAttr = getAttribute(node, "name") ?? getAttribute(node, "id");
  const name = (nameAttr ? stringValueOf(nameAttr) : undefined) ?? "";
  if (PURPOSE_NAMES.test(name)) return "user";
  return type === "url" || AMBIGUOUS_NAMES.test(name) ? "ambiguous" : "none";
}

export const autocompletePurposeCheck: AccessibilityCheck = {
  id: "autocomplete-purpose",
  run(source) {
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      const purpose = purposeOf(node);
      if (purpose === "none") return;
      if (
        getAttribute(node, "autoComplete") !== undefined ||
        getAttribute(node, "autocomplete") !== undefined
      ) {
        return;
      }

      findings.push({
        checkId: "autocomplete-purpose",
        kind: purpose === "user" ? "violation" : "warning",
        severity: "moderate",
        confidence: purpose === "user" ? "high" : "low",
        reason:
          purpose === "ambiguous"
            ? "This field has no autocomplete token. It needs one if it asks for the user's own details (WCAG 1.3.5)."
            : "Identity field has no autocomplete token, so browsers and password managers cannot fill it (WCAG 1.3.5).",
        location: locationOf(source, node),
        fix: null,
      });
    });
    return findings;
  },
};

function collectFormHosts(sourceFile: ts.SourceFile): JsxTagNode[] {
  const hosts: JsxTagNode[] = [];
  visitJsxTags(sourceFile, (node) => {
    if (tagNameOf(node) === "form") hosts.push(node);
  });
  return hosts;
}

function textAroundForm(formNode: JsxTagNode): string {
  const parts: string[] = [];
  const element = jsxElementOf(formNode);
  if (element) parts.push(textContentOf(element));
  for (const name of ["name", "id", "aria-label", "action"]) {
    const value = stringAttribute(formNode, name);
    if (value) parts.push(value);
  }
  return stripConsentBoilerplate(parts.join(" "));
}

function subtreeHasSafeguard(formNode: JsxTagNode): boolean {
  const element = jsxElementOf(formNode);
  if (!element) return false;

  for (const tag of descendantTags(element)) {
    const tagName = tagNameOf(tag);
    if (tagName === "input") {
      const type = stringAttribute(tag, "type") ?? "text";
      if (type === "checkbox") {
        const labelText = accessibleTextOf(tag, element);
        if (AGREE_LABEL.test(labelText)) return true;
      }
    }

    if (tagName === "button") {
      const typeAttr = getAttribute(tag, "type");
      const type = typeAttr ? stringValueOf(typeAttr)?.toLowerCase() : "submit";
      const labelText = accessibleTextOf(tag, element);
      if (
        matchesMultilingual(CONFIRM_LABEL, labelText) ||
        matchesMultilingual(AGREE_LABEL, labelText)
      ) {
        return true;
      }
      if (type === "button") {
        continue;
      }
    }
  }

  for (const name of ERROR_PREVENTION_CONFIRM_DATA_ATTRS) {
    if (getAttribute(formNode, name)) return true;
  }

  return false;
}

function accessibleTextOf(tag: JsxTagNode, formElement: ts.JsxElement): string {
  const ariaValue = stringAttribute(tag, "aria-label");
  if (ariaValue) return ariaValue;
  const child = jsxElementOf(tag);
  if (child) return textContentOf(child);
  return textContentOf(formElement);
}

function handlerUsesConfirm(formNode: JsxTagNode): boolean {
  for (const name of ["onSubmit", "onClick"]) {
    const attr = getAttribute(formNode, name);
    if (!attr?.initializer || !ts.isJsxExpression(attr.initializer)) continue;
    const expression = attr.initializer.expression;
    if (!expression) continue;
    if (/\bconfirm\s*\(/.test(expression.getText())) return true;
  }
  return false;
}

export const errorPreventionCheck: AccessibilityCheck = {
  id: "error-prevention",
  run(source) {
    const findings: RawFinding[] = [];
    const forms = collectFormHosts(source.sourceFile);

    for (const formNode of forms) {
      const context = textAroundForm(formNode);
      if (!matchesMultilingual(HIGH_RISK, context)) continue;
      if (subtreeHasSafeguard(formNode) || handlerUsesConfirm(formNode)) {
        continue;
      }

      findings.push({
        checkId: "error-prevention",
        kind: "warning",
        severity: "serious",
        confidence: "medium",
        reason:
          "High-impact form may submit without a review, confirm, or agreement step (WCAG 3.3.4 / RGAA 11.12).",
        location: locationOf(source, formNode),
        fix: null,
      });
    }

    const risky: ts.JsxElement[] = [];
    visitJsxElements(source.sourceFile, (element) => {
      const opening = element.openingElement;
      if (tagNameOf(opening) === "form") return;
      const text = textContentOf(element);
      if (!matchesMultilingual(HIGH_RISK, stripConsentBoilerplate(text)))
        return;

      const submitLike = descendantTags(element).some((tag) => {
        const name = tagNameOf(tag);
        if (name !== "button") return false;
        const typeAttr = getAttribute(tag, "type");
        const type = typeAttr
          ? stringValueOf(typeAttr)?.toLowerCase()
          : "submit";
        return type === "submit";
      });
      if (!submitLike) return;

      const safeguard = descendantTags(element).some((tag) => {
        const label = accessibleTextOf(tag, element);
        return (
          matchesMultilingual(CONFIRM_LABEL, label) ||
          matchesMultilingual(AGREE_LABEL, label)
        );
      });
      if (!safeguard) risky.push(element);
    });
    for (const element of risky) {
      // Its ancestors hold the same text and button: one report per action.
      const inner = risky.some(
        (other) =>
          other !== element &&
          other.pos >= element.pos &&
          other.end <= element.end,
      );
      if (inner) continue;
      findings.push({
        checkId: "error-prevention",
        kind: "warning",
        severity: "serious",
        confidence: "low",
        reason:
          "Component with a high-impact submit action may lack a confirm or review step (WCAG 3.3.4).",
        location: locationOf(source, element.openingElement),
        fix: null,
      });
    }

    return findings;
  },
};

const IDENTITY_AUTOCOMPLETE = new Set([
  "email",
  "username",
  "name",
  "given-name",
  "family-name",
  "tel",
  "street-address",
  "postal-code",
  "country",
]);

const IDENTITY_TYPES = new Set(["email", "tel", "text", "password"]);

interface FieldRef {
  key: string;
  node: Parameters<typeof locationOf>[1];
}

function fieldKey(node: Parameters<typeof getAttribute>[0]): string | null {
  const tag = tagNameOf(node);
  if (tag !== "input") return null;
  const type = stringAttribute(node, "type") ?? "text";
  if (!IDENTITY_TYPES.has(type)) return null;

  const auto =
    getAttribute(node, "autoComplete") ?? getAttribute(node, "autocomplete");
  const token = auto ? stringValueOf(auto)?.toLowerCase() : undefined;
  if (token && IDENTITY_AUTOCOMPLETE.has(token)) return token;

  const nameAttr = getAttribute(node, "name") ?? getAttribute(node, "id");
  const name = nameAttr ? stringValueOf(nameAttr)?.toLowerCase() : undefined;
  if (!name) return null;
  if (IDENTITY_AUTOCOMPLETE.has(name)) return name;
  if (/email|username|phone|address|postal|zip|country|name/.test(name)) {
    return name;
  }
  return null;
}

function hasHiddenCarryover(sourceFile: ts.SourceFile, key: string): boolean {
  let found = false;
  visitJsxTags(sourceFile, (node) => {
    if (found) return;
    if (tagNameOf(node) !== "input") return;
    const type = stringAttribute(node, "type") ?? "text";
    if (type !== "hidden") return;
    const nameAttr = getAttribute(node, "name") ?? getAttribute(node, "id");
    const name = nameAttr ? stringValueOf(nameAttr)?.toLowerCase() : undefined;
    if (name && (name === key || name.includes(key))) found = true;
  });
  return found;
}

export const redundantEntryCheck: AccessibilityCheck = {
  id: "redundant-entry",
  run(source) {
    const fields: FieldRef[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      const key = fieldKey(node);
      if (!key) return;
      fields.push({ key, node });
    });

    const counts = new Map<string, FieldRef[]>();
    for (const field of fields) {
      const bucket = counts.get(field.key) ?? [];
      bucket.push(field);
      counts.set(field.key, bucket);
    }

    const findings: RawFinding[] = [];
    for (const [key, bucket] of counts) {
      if (bucket.length < 2) continue;
      if (hasHiddenCarryover(source.sourceFile, key)) continue;
      for (const field of bucket.slice(1)) {
        findings.push({
          checkId: "redundant-entry",
          kind: "warning",
          severity: "moderate",
          confidence: "low",
          reason: `Identity field "${key}" is collected more than once without a hidden carry-over or autocomplete reuse (WCAG 3.3.7).`,
          location: locationOf(source, field.node),
          fix: null,
        });
      }
    }
    return findings;
  },
};

function blocksPaste(node: Parameters<typeof getAttribute>[0]): boolean {
  const paste = getAttribute(node, "onPaste");
  if (!paste?.initializer || !ts.isJsxExpression(paste.initializer)) {
    return false;
  }
  const expression = paste.initializer.expression;
  if (!expression) return false;
  const text = expression.getText();
  return text.includes("preventDefault");
}

export const accessibleAuthCheck: AccessibilityCheck = {
  id: "accessible-auth",
  run(source) {
    const findings: RawFinding[] = [];
    visitJsxTags(source.sourceFile, (node) => {
      if (!isAuthField(node)) return;

      const auto =
        getAttribute(node, "autoComplete") ??
        getAttribute(node, "autocomplete");
      if (auto) {
        const value = stringValueOf(auto)?.toLowerCase();
        if (value === "off" || value === "false") {
          findings.push({
            checkId: "accessible-auth",
            kind: "violation",
            severity: "serious",
            confidence: "high",
            reason:
              "Authentication field disables autocomplete, blocking password managers and assistive fill (WCAG 3.3.8).",
            location: locationOf(source, node),
            fix: null,
          });
        }
      }

      if (blocksPaste(node)) {
        findings.push({
          checkId: "accessible-auth",
          kind: "violation",
          severity: "serious",
          confidence: "high",
          reason:
            "Authentication field blocks paste, preventing password managers from filling credentials (WCAG 3.3.8).",
          location: locationOf(source, node),
          fix: null,
        });
      }

      const readOnly =
        getAttribute(node, "readOnly") ?? getAttribute(node, "readonly");
      if (readOnly && booleanAttributeValue(readOnly)) {
        const autoValue = auto ? stringValueOf(auto)?.toLowerCase() : undefined;
        if (autoValue && AUTH_AUTOCOMPLETE.has(autoValue)) {
          findings.push({
            checkId: "accessible-auth",
            kind: "warning",
            severity: "moderate",
            confidence: "low",
            reason:
              "Read-only authentication field may block user-controlled entry; confirm users can paste or use autofill (WCAG 3.3.8).",
            location: locationOf(source, node),
            fix: null,
          });
        }
      }
    });
    return findings;
  },
};

function isObjectRecognitionCaptcha(
  node: Parameters<typeof getAttribute>[0],
): boolean {
  const labelText = stringAttribute(node, "aria-label") ?? "";
  const size = getAttribute(node, "size");
  const challenge = getAttribute(node, "challenge");

  return isObjectRecognitionCaptchaSignal({
    tagName: tagNameOf(node),
    contextText: `${attributeContextOf(node)} ${labelText}`,
    hasSizeOrChallengeAttr: Boolean(size || challenge),
  });
}

function authContextNearby(node: ts.Node, sourceFile: ts.SourceFile): boolean {
  let foundAuth = false;
  visitJsxTags(sourceFile, (candidate) => {
    if (foundAuth) return;
    if (!isAuthField(candidate)) return;
    if (
      candidate.getStart() >= node.getStart() - 4000 &&
      candidate.getStart() <= node.getEnd() + 4000
    ) {
      foundAuth = true;
    }
  });
  return foundAuth;
}

export const accessibleAuthEnhancedCheck: AccessibilityCheck = {
  id: "accessible-auth-enhanced",
  run(source) {
    const findings: RawFinding[] = [];

    visitJsxTags(source.sourceFile, (node) => {
      if (!isObjectRecognitionCaptcha(node)) return;
      if (!authContextNearby(node, source.sourceFile)) return;

      findings.push({
        checkId: "accessible-auth-enhanced",
        kind: "warning",
        severity: "serious",
        confidence: "medium",
        reason:
          "Authentication may require object-recognition or image-selection CAPTCHA without an allowed alternative (WCAG 3.3.9).",
        location: locationOf(source, node),
        fix: null,
      });
    });

    return findings;
  },
};

const CAPTCHA_HOSTS = new Set<string>(CAPTCHA_COMPONENT_HOSTS);

/** Invisible reCAPTCHA shows no challenge, so RGAA 1.5 has nothing to offer an alternative to. */
const INVISIBLE_CAPTCHA =
  /\b(?:grecaptcha\.execute|executeRecaptcha|getRecaptchaToken|GoogleReCaptcha(?:Provider)?|useGoogleReCaptcha|recaptcha[-_ ]?v3)\b/i;

function isCaptchaHost(node: JsxTagNode): boolean {
  const tag = tagNameOf(node);
  if (CAPTCHA_HOSTS.has(tag)) return true;
  const id = getAttribute(node, "id");
  if (id && /error|message|hint/i.test(idKeyOf(id) ?? "")) return false;
  if (INVISIBLE_CAPTCHA.test(node.getSourceFile().text)) return false;
  return matchesMultilingual(CAPTCHA_TOKEN, attributeContextOf(node));
}

function controlLabel(tag: JsxTagNode): string {
  const child = jsxElementOf(tag);
  return [
    stringAttribute(tag, "aria-label") ?? "",
    child ? textContentOf(child) : "",
    stringAttribute(tag, "href") ?? "",
  ].join(" ");
}

function subtreeHasAlternative(node: JsxTagNode): boolean {
  const element = jsxElementOf(node);
  if (!element) return false;

  for (const tag of descendantTags(element)) {
    const tagName = tagNameOf(tag);
    if (tagName === "a" || tagName === "button") {
      if (matchesMultilingual(CAPTCHA_ALTERNATIVE, controlLabel(tag)))
        return true;
    }
    if (tagName === "audio") return true;
  }

  for (const name of ["audioCaptcha", "audioChallenge", "data-audio-captcha"]) {
    if (getAttribute(node, name)) return true;
  }

  return false;
}

function containerHasAlternative(node: JsxTagNode): boolean {
  if (subtreeHasAlternative(node)) return true;

  const self = ts.isJsxOpeningElement(node) ? node.parent : node;
  const parent = self.parent;
  if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent)) return false;

  for (const child of parent.children) {
    if (child === self) continue;
    const tag = tagNodeOfJsxChild(child);
    if (!tag) continue;
    if (subtreeHasAlternative(tag)) return true;
    const tagName = tagNameOf(tag);
    if (tagName === "a" || tagName === "button") {
      if (matchesMultilingual(CAPTCHA_ALTERNATIVE, controlLabel(tag)))
        return true;
    }
  }

  return false;
}

function findCaptchaAncestor(node: ts.Node): JsxTagNode | undefined {
  return closestElement(node, isCaptchaHost)?.openingElement;
}

export const captchaAlternativeCheck: AccessibilityCheck = {
  id: "captcha-alternative",
  run(source) {
    const findings: RawFinding[] = [];
    const reported = new Set<string>();

    visitJsxTags(source.sourceFile, (node) => {
      if (!isCaptchaHost(node)) return;
      const key = node.getSourceFile().fileName + node.getStart();
      if (reported.has(key)) return;
      reported.add(key);

      if (containerHasAlternative(node)) return;

      findings.push({
        checkId: "captcha-alternative",
        kind: "warning",
        severity: "serious",
        confidence: "medium",
        reason:
          "CAPTCHA component does not expose an audio, logic, or human-contact alternative (RGAA 1.5 / WCAG 1.1.1).",
        location: locationOf(source, node),
        fix: null,
      });
    });

    visitJsxTags(source.sourceFile, (node) => {
      if (tagNameOf(node) !== "img") return;
      const altText = stringAttribute(node, "alt") ?? "";
      const srcText = stringAttribute(node, "src") ?? "";
      if (!matchesMultilingual(CAPTCHA_TOKEN, `${altText} ${srcText}`)) return;

      const host = findCaptchaAncestor(node) ?? node;
      if (containerHasAlternative(host)) return;

      findings.push({
        checkId: "captcha-alternative",
        kind: "warning",
        severity: "moderate",
        confidence: "low",
        reason:
          "Image CAPTCHA may lack a non-visual alternative modality nearby (RGAA 1.5).",
        location: locationOf(source, node),
        fix: null,
      });
    });

    return findings;
  },
};
