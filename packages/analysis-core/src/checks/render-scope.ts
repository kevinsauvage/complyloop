import ts from "typescript";

import { type JsxTagNode, tagNameOf } from "../parse.ts";

export function isComponentTag(node: JsxTagNode): boolean {
  return /^[A-Z]|\./.test(tagNameOf(node));
}

export function hasComponentAncestor(node: JsxTagNode): boolean {
  let current: ts.Node | undefined = (
    ts.isJsxOpeningElement(node) ? node.parent : node
  ).parent;
  while (current) {
    if (ts.isJsxElement(current) && isComponentTag(current.openingElement)) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function functionNameOf(fn: ts.Node): string | undefined {
  if (
    (ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) &&
    fn.name
  ) {
    return fn.name.text;
  }
  // `const Card = memo(forwardRef(() => …))`
  let holder: ts.Node = fn.parent;
  while (ts.isCallExpression(holder) || ts.isParenthesizedExpression(holder)) {
    holder = holder.parent;
  }
  return ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)
    ? holder.name.text
    : undefined;
}

export function isComponentFunction(fn: ts.Node): boolean {
  return /^[A-Z]/.test(functionNameOf(fn) ?? "");
}

/** The component a node belongs to, else its outermost function, else the file. */
export function componentOf(node: ts.Node): ts.Node {
  let outermost: ts.Node = node.getSourceFile();
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isFunctionLike(current)) {
      if (isComponentFunction(current)) return current;
      outermost = current;
    }
    current = current.parent;
  }
  return outermost;
}

function pathToRoot(node: ts.Node): ts.Node[] {
  const path: ts.Node[] = [];
  for (let at: ts.Node | undefined = node; at; at = at.parent) path.push(at);
  return path.reverse();
}

function returnsBefore(path: readonly ts.Node[], from: number): boolean {
  for (let index = from; index < path.length; index += 1) {
    const step = path[index]!;
    if (ts.isReturnStatement(step)) return true;
    if (ts.isFunctionLike(step)) return false;
  }
  return false;
}

/** Whether something below `from` decides if the node renders, or how often. */
function isConditional(path: readonly ts.Node[], from: number): boolean {
  return path.slice(from).some((step, index) => {
    const parent = path[from + index - 1];
    if (!parent) return false;
    if (ts.isFunctionLike(step)) return true;
    if (ts.isConditionalExpression(parent)) return step !== parent.condition;
    if (ts.isIfStatement(parent)) return step !== parent.expression;
    if (ts.isBinaryExpression(parent)) return step === parent.right;
    return ts.isCaseOrDefaultClause(step) || ts.isJsxAttribute(step);
  });
}

export type RenderedTogether = "always" | "sometimes" | "never" | "unknown";

/**
 * How two tags of one file relate on screen. "sometimes": `first` renders only under a condition
 * that `second` does not share. "unknown": they sit in separate pieces of JSX.
 */
export function renderedTogether(
  first: JsxTagNode,
  second: JsxTagNode,
): RenderedTogether {
  const a = pathToRoot(first);
  const b = pathToRoot(second);
  let split = 0;
  while (split < a.length && split < b.length && a[split] === b[split]) {
    split += 1;
  }
  const common = a[split - 1]!;
  const [left, right] = [a[split], b[split]];

  if (left && right) {
    if (
      ts.isConditionalExpression(common) &&
      left !== common.condition &&
      right !== common.condition
    ) {
      return "never";
    }
    if (
      ts.isIfStatement(common) &&
      left !== common.expression &&
      right !== common.expression
    ) {
      return "never";
    }
    if (
      ts.isBinaryExpression(common) &&
      (common.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        common.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      return "never";
    }
    if (ts.isCaseBlock(common)) return "never";
  }
  if (componentOf(first) !== componentOf(second)) return "unknown";
  if (
    !a
      .slice(0, split)
      .some((node) => ts.isJsxElement(node) || ts.isJsxFragment(node))
  ) {
    return returnsBefore(a, split) && returnsBefore(b, split)
      ? "never"
      : "unknown";
  }
  return isConditional(a, split) ? "sometimes" : "always";
}
