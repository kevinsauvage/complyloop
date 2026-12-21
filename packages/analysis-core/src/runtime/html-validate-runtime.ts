/**
 * Validates the generated DOM, which RGAA prescribes, so it can pass a requirement.
 * We serialize it ourselves and record each element's offset to map messages back to nodes.
 */
import type { HtmlValidate } from "html-validate";
import type { Page } from "playwright-core";

import { htmlValidatePackageVersion } from "../analyzer-versions.ts";
import { offsetAt as offsetForLineColumn } from "../parse.ts";
import type { RawFinding } from "../types.ts";
import { describeAxeElement, htmlSnippet } from "./dom-location.ts";
import {
  checkIdForHtmlValidateRule,
  HTML_VALIDATE_TO_CHECK_RULE_IDS,
} from "./html-validate-map.ts";
import { rawFindingFromDom } from "./raw-finding-from-dom.ts";

/** Keys derive from the rule→check map so the runner and the map cannot drift. */
const RENDERED_RULES = Object.fromEntries(
  HTML_VALIDATE_TO_CHECK_RULE_IDS.map((ruleId) => [ruleId, "error" as const]),
) as Record<(typeof HTML_VALIDATE_TO_CHECK_RULE_IDS)[number], "error">;

export const HTML_VALIDATE_RENDERED_RULE_IDS = Object.keys(
  RENDERED_RULES,
) as Array<keyof typeof RENDERED_RULES>;

export const HTML_VALIDATE_INPUT_KIND = "live-dom-serialization" as const;

// Lazy: importing this module must not load html-validate.
let validatorPromise: Promise<HtmlValidate> | null = null;
function getValidator(): Promise<HtmlValidate> {
  validatorPromise ??= import("html-validate").then(
    (module) => new module.HtmlValidate({ root: true, rules: RENDERED_RULES }),
  );
  return validatorPromise;
}

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

interface SerializedElement {
  offset: number;
  closeEndOffset?: number;
  selector: string;
  html: string;
}

export interface SerializeDocumentResult {
  html: string;
  elements: SerializedElement[];
}

/** Self-contained (`voidTags` is an argument) so Playwright can serialize it. */
export function serializeDocument(voidTags: string[]): SerializeDocumentResult {
  const VOID = new Set(voidTags);
  const out: SerializeDocumentResult = { html: "", elements: [] };

  function escText(v: unknown): string {
    return String(v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }
  function escAttrValue(v: unknown): string {
    return String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  }

  function selectorOf(el: Element): string {
    if (el.id) {
      return `#${el.id.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1")}`;
    }
    const parts: string[] = [];
    let current: Element | null = el;
    let depth = 0;
    while (current && depth < 6) {
      const tag = current.tagName.toLowerCase();
      const parent: Element | null = current.parentElement;
      let seg = tag;
      if (parent) {
        let index = 1;
        for (const child of parent.children) {
          if (child.tagName === current.tagName) {
            if (child === current) break;
            index += 1;
          }
        }
        if (index > 1) seg += `:nth-of-type(${index})`;
      }
      parts.unshift(seg);
      current = parent;
      depth += 1;
    }
    return parts.join(" > ");
  }

  function build(node: Node): void {
    if (node.nodeType === 3) {
      out.html += escText(node.nodeValue);
      return;
    }
    if (node.nodeType === 8) return;
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const isVoid = VOID.has(tag);
    const offset = out.html.length;

    let open = `<${tag}`;
    for (const attr of Array.from(el.attributes)) {
      open += ` ${attr.name}="${escAttrValue(attr.value)}"`;
    }
    open += isVoid ? "/>" : ">";
    out.html += open;

    const snippet = (el.outerHTML || "").replace(/\s+/g, " ").trim();
    // Must match HTML_SNIPPET_TRUNCATE_LENGTH/MAX_LENGTH in dom-location.ts (stringified, cannot import).
    const elIndex = out.elements.length;
    out.elements.push({
      offset,
      selector: selectorOf(el),
      html: snippet.length > 200 ? `${snippet.slice(0, 197)}…` : snippet,
    });

    if (!isVoid) {
      for (const child of Array.from(el.childNodes)) build(child);
      out.html += `</${tag}>`;
      out.elements[elIndex]!.closeEndOffset = out.html.length;
    } else {
      out.elements[elIndex]!.closeEndOffset = out.html.length;
    }
  }

  build(document.documentElement);
  return out;
}

async function captureSerializedDom(
  page: Page,
): Promise<SerializeDocumentResult> {
  const runInPage = (arg: {
    source: string;
    voidTags: string[];
  }): SerializeDocumentResult => {
    const fn = new Function(`return (${arg.source});`)() as (
      tags: string[],
    ) => SerializeDocumentResult;
    return fn(arg.voidTags);
  };
  return page.evaluate(runInPage, {
    source: serializeDocument.toString(),
    voidTags: [...VOID_ELEMENTS],
  }) as unknown as Promise<SerializeDocumentResult>;
}

interface HtmlValidateMessage {
  ruleId?: string;
  severity?: number;
  line?: number;
  column?: number;
  message?: string;
}

function elementAtOffset(
  elements: SerializedElement[],
  offset: number,
): SerializedElement | undefined {
  let match: SerializedElement | undefined;
  for (const el of elements) {
    const end = el.closeEndOffset ?? el.offset;
    if (offset >= el.offset && offset < end) {
      if (!match || el.offset >= match.offset) match = el;
    }
  }
  if (match) return match;

  for (const el of elements) {
    if (el.offset <= offset) match = el;
    else break;
  }
  return match;
}

function findingConfidence(checkId: string): RawFinding["confidence"] {
  return checkId === "markup-nesting" ? "medium" : "high";
}

function htmlValidateReason(
  msg: HtmlValidateMessage,
  version: string | undefined,
): string {
  const rule = msg.ruleId ?? "unknown";
  const detail = msg.message ?? "structural HTML issue";
  const versionLabel = version ?? "unknown";
  return (
    `Live DOM serialization (html-validate ${versionLabel}, not SSR/source HTML): ` +
    `[${rule}] ${detail}. Browser-repaired tree only; doctype omitted from validated string.`
  );
}

function findingSeverity(checkId: string): RawFinding["severity"] {
  return checkId === "css-for-presentation" ? "moderate" : "serious";
}

export async function htmlValidateFindingsFromSerialized(
  serialized: SerializeDocumentResult,
  url: string,
  options?: { doctypeIncludedInInput?: boolean },
): Promise<RawFinding[]> {
  const validator = await getValidator();
  const report = validator.validateStringSync(serialized.html, url);
  const messages: HtmlValidateMessage[] = report.results[0]?.messages ?? [];
  const findings: RawFinding[] = [];
  const version = htmlValidatePackageVersion();
  const doctypeIncludedInInput = options?.doctypeIncludedInInput ?? false;

  for (const msg of messages) {
    if (msg.severity !== 2) continue;
    if (!msg.ruleId) continue;
    const checkId = checkIdForHtmlValidateRule(msg.ruleId);
    if (!checkId) continue;

    const line = msg.line ?? 1;
    const column = msg.column ?? 1;
    const offset = offsetForLineColumn(serialized.html, line, column);
    const el = elementAtOffset(serialized.elements, offset);

    findings.push(
      rawFindingFromDom({
        checkId,
        kind: "violation",
        severity: findingSeverity(checkId),
        confidence: findingConfidence(checkId),
        reason: htmlValidateReason(msg, version),
        url,
        selector: el?.selector ?? "(document)",
        snippet: htmlSnippet(el?.html ?? "(whole document)"),
        elementLabel: el ? describeAxeElement(el.html, el.selector) : undefined,
        context: msg.message,
        analyzerId: "html-validate",
        analyzerRuleId: msg.ruleId,
        analyzerVersion: version,
        validationInput: HTML_VALIDATE_INPUT_KIND,
        validationRules: [...HTML_VALIDATE_RENDERED_RULE_IDS],
        doctypeIncludedInInput,
      }),
    );
  }

  return findings;
}

export async function htmlValidateFindingsForPage(
  page: Page,
  url: string,
): Promise<RawFinding[]> {
  const serialized = await captureSerializedDom(page);
  return htmlValidateFindingsFromSerialized(serialized, url, {
    doctypeIncludedInInput: false,
  });
}
