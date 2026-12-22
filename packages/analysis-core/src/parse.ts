import ts from "typescript";

import type { SourceLocation, Span } from "./contract/finding-types.ts";

export interface ParsedSource {
  filePath: string;
  text: string;
  sourceFile: ts.SourceFile;
}

export type JsxTagNode = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

export function parseSource(filePath: string, text: string): ParsedSource {
  const sourceFile = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  return { filePath, text, sourceFile };
}

/** The parser guesses its way past errors, so a tree always comes back. */
export function hasSyntaxError(parsed: ParsedSource): boolean {
  const { parseDiagnostics } = parsed.sourceFile as ts.SourceFile & {
    parseDiagnostics?: readonly unknown[];
  };
  return (parseDiagnostics?.length ?? 0) > 0;
}

interface JsxIndex {
  tags: JsxTagNode[];
  elements: ts.JsxElement[];
}

/** One walk per file, shared by every check. */
const jsxIndexCache = new WeakMap<ts.SourceFile, JsxIndex>();

function jsxIndexFor(sourceFile: ts.SourceFile): JsxIndex {
  const cached = jsxIndexCache.get(sourceFile);
  if (cached) return cached;
  const index: JsxIndex = { tags: [], elements: [] };
  const walk = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      index.tags.push(node);
    } else if (ts.isJsxElement(node)) {
      index.elements.push(node);
    }
    ts.forEachChild(node, walk);
  };
  walk(sourceFile);
  jsxIndexCache.set(sourceFile, index);
  return index;
}

export function visitJsxTags(
  sourceFile: ts.SourceFile,
  visit: (node: JsxTagNode) => void,
): void {
  for (const node of jsxIndexFor(sourceFile).tags) visit(node);
}

export function visitJsxElements(
  sourceFile: ts.SourceFile,
  visit: (element: ts.JsxElement) => void,
): void {
  for (const element of jsxIndexFor(sourceFile).elements) visit(element);
}

export function tagNameOf(node: JsxTagNode): string {
  return node.tagName.getText();
}

export function jsxElementOf(node: JsxTagNode): ts.JsxElement | undefined {
  if (ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent)) {
    return node.parent;
  }
  return undefined;
}

export function getAttribute(
  node: JsxTagNode,
  name: string,
): ts.JsxAttribute | undefined {
  for (const prop of node.attributes.properties) {
    if (ts.isJsxAttribute(prop) && prop.name.getText() === name) {
      return prop;
    }
  }
  return undefined;
}

export function stringValueOf(attr: ts.JsxAttribute): string | undefined {
  const initializer = attr.initializer;
  if (!initializer) return undefined;
  if (ts.isStringLiteral(initializer)) return initializer.text;
  if (ts.isJsxExpression(initializer) && initializer.expression) {
    const expr = initializer.expression;
    if (ts.isStringLiteral(expr)) return expr.text;
    if (ts.isNumericLiteral(expr)) return expr.text;
  }
  return undefined;
}

export function stringAttribute(
  node: JsxTagNode,
  name: string,
): string | undefined {
  const attribute = getAttribute(node, name);
  return attribute && stringValueOf(attribute);
}

export function hasAnyAttr(
  node: JsxTagNode,
  names: ReadonlyArray<string>,
): boolean {
  return names.some((name) => getAttribute(node, name) !== undefined);
}

export function booleanAttributeValue(
  attr: ts.JsxAttribute | undefined,
): boolean | null {
  if (!attr) return false;
  if (!attr.initializer) return true;
  const lit = stringValueOf(attr);
  if (lit !== undefined) return lit !== "false";
  if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
    const kind = attr.initializer.expression.kind;
    if (kind === ts.SyntaxKind.TrueKeyword) return true;
    if (kind === ts.SyntaxKind.FalseKeyword) return false;
  }
  return null;
}

export function spanOf(node: ts.Node, sourceFile: ts.SourceFile): Span {
  return { start: node.getStart(sourceFile), end: node.getEnd() };
}

/** Offset lookup for 1-based positions; build it once per text. */
export function offsetFinder(
  text: string,
): (line: number, column: number) => number {
  const starts = [0];
  for (
    let at = text.indexOf("\n");
    at !== -1;
    at = text.indexOf("\n", at + 1)
  ) {
    starts.push(at + 1);
  }
  return (line, column) =>
    Math.min(
      (starts[Math.max(line, 1) - 1] ?? text.length) + Math.max(column, 1) - 1,
      text.length,
    );
}

export function attributeRemovalSpan(
  attr: ts.JsxAttribute,
  sourceFile: ts.SourceFile,
  text: string,
): Span {
  const start = attr.getStart(sourceFile);
  const end = attr.getEnd();
  let adjustedStart = start;
  while (adjustedStart > 0 && /[ \t\n\r]/.test(text[adjustedStart - 1]!)) {
    adjustedStart -= 1;
  }
  return { start: adjustedStart, end };
}

export function snippetForSpan(
  text: string,
  start: number,
  end: number,
): string {
  const lineStart = text.lastIndexOf("\n", Math.max(start - 1, 0)) + 1;
  const nextNewline = text.indexOf("\n", end);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  return text.slice(lineStart, lineEnd).trim();
}

export function locationOf(
  source: ParsedSource,
  node: ts.Node,
): SourceLocation {
  const start = node.getStart(source.sourceFile);
  const position = source.sourceFile.getLineAndCharacterOfPosition(start);
  const span = spanOf(node, source.sourceFile);
  return {
    kind: "source",
    filePath: source.filePath,
    line: position.line + 1,
    column: position.character + 1,
    snippet: snippetForSpan(source.text, start, span.end),
    span,
  };
}

const NAMING_PROPS = ["aria-label", "aria-labelledby", "title", "alt", "label"];
const FORM_CONTROL_TAGS = new Set(["input", "select", "textarea"]);

export type ContentName = "named" | "unnamed" | "unknown";

function nameFromTag(
  tag: JsxTagNode,
  element: ts.JsxElement | undefined,
): ContentName {
  if (booleanAttributeValue(getAttribute(tag, "aria-hidden")) === true) {
    return "unnamed";
  }
  const isComponent = /^[A-Z]|\./.test(tagNameOf(tag));
  const props = isComponent ? NAMING_PROPS : NAMING_PROPS.slice(0, 3);
  if (tagNameOf(tag) === "img") props.push("alt");
  for (const name of props) {
    const attr = getAttribute(tag, name);
    if (!attr) continue;
    const literal = stringValueOf(attr);
    if (literal === undefined || literal.trim().length > 0) return "named";
    if (name === "alt") return "unnamed";
  }
  const content = element ? contentName(element) : "unnamed";
  if (content !== "unnamed") return content;
  return isComponent ||
    isPropSpreadingHost(tag) ||
    FORM_CONTROL_TAGS.has(tagNameOf(tag))
    ? "unknown"
    : "unnamed";
}

/** The accessible name an element gets from its children; "unknown" when a component decides. */
export function contentName(
  element: ts.JsxElement | ts.JsxFragment,
): ContentName {
  let result: ContentName = "unnamed";
  for (const child of element.children) {
    let name: ContentName = "unnamed";
    if (ts.isJsxText(child)) {
      if (child.text.trim().length > 0) name = "named";
    } else if (ts.isJsxExpression(child)) {
      if (child.expression) name = "named";
    } else if (ts.isJsxFragment(child)) {
      name = contentName(child);
    } else if (ts.isJsxElement(child)) {
      name = nameFromTag(child.openingElement, child);
    } else {
      name = nameFromTag(child, undefined);
    }
    if (name === "named") return "named";
    if (name === "unknown") result = "unknown";
  }
  return result;
}

export function hasTextContent(element: ts.JsxElement): boolean {
  return contentName(element) === "named";
}

export function humanizeFileName(value: string): string {
  const base = value.split("/").pop() ?? value;
  const withoutExtension = base.replace(/\.[a-z0-9]+$/i, "");
  const words = withoutExtension.replace(/[-_]+/g, " ").trim();
  if (words.length === 0) return "";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Props spread onto a host tag: the label belongs at the call site. */
export function isPropSpreadingHost(node: JsxTagNode): boolean {
  return node.attributes.properties.some((prop) =>
    ts.isJsxSpreadAttribute(prop),
  );
}

const ARIA_NAME_PROPERTIES = ["aria-label", "aria-labelledby"] as const;

export function hasAriaName(
  node: JsxTagNode,
  options: { includeTitle?: boolean } = {},
): boolean {
  const includeTitle = options.includeTitle !== false;
  return (
    hasAnyAttr(node, ARIA_NAME_PROPERTIES) ||
    (includeTitle && getAttribute(node, "title") !== undefined)
  );
}

export function hasAttrOnAncestors(
  node: ts.Node,
  attrName: string,
  options?: { stopAtHtml?: boolean },
): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      ts.isJsxOpeningElement(current) ||
      ts.isJsxSelfClosingElement(current)
    ) {
      if (options?.stopAtHtml && tagNameOf(current) === "html") return false;
      if (getAttribute(current, attrName) !== undefined) return true;
    } else if (ts.isJsxElement(current)) {
      if (options?.stopAtHtml && tagNameOf(current.openingElement) === "html") {
        return false;
      }
      if (getAttribute(current.openingElement, attrName) !== undefined)
        return true;
    }
    current = current.parent;
  }
  return false;
}

export function collectJsxTexts(
  sourceFile: ts.SourceFile,
  options?: { minLength?: number },
): Array<{ node: ts.JsxText; text: string }> {
  const minLength = options?.minLength ?? 1;
  const texts: Array<{ node: ts.JsxText; text: string }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      const trimmed = node.text.trim();
      if (trimmed.length >= minLength) texts.push({ node, text: trimmed });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return texts;
}
