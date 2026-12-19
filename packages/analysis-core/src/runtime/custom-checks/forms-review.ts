import type { Page } from "playwright-core";

import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

/** RGAA 11.10.1 and 11.10.2: a required field with no visible marker in its label or linked text. */
export async function requiredFieldMarkerViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const marker =
      /\*|\b(?:required|obligatoire|obligatoires|requis|requise|pflichtfeld|obbligatorio|obligatorio|verplicht|obrigat[óo]rio)\b/i;
    const allRequired =
      /(?:all|every|tous|toutes|tout|alle|todos|tutti)[^.]{0,60}(?:required|obligatoires?|requis|pflicht|obligatorios?|obbligatori)/i;
    function textOf(ids: string | null): string {
      return (ids ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    }
    const found: ReturnType<typeof captureHit>[] = [];
    const fields = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea",
      ),
    );
    for (const field of fields) {
      if (found.length >= 5) break;
      const required =
        field.hasAttribute("required") ||
        field.getAttribute("aria-required") === "true";
      if (!required) continue;
      const rect = field.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const labels = Array.from(field.labels ?? [])
        .map((label) => label.textContent ?? "")
        .join(" ");
      const text = [
        labels,
        field.getAttribute("aria-label") ?? "",
        textOf(field.getAttribute("aria-labelledby")),
        textOf(field.getAttribute("aria-describedby")),
        field.closest("label")?.textContent ?? "",
      ].join(" ");
      if (marker.test(text)) continue;
      const scope = field.closest("form, fieldset")?.textContent ?? "";
      if (allRequired.test(scope)) continue;
      found.push(captureHit(field));
    }
    return found;
  });
  if (hits.length === 0) return null;
  return {
    id: "required-field-marker",
    impact: "moderate",
    description:
      "A required field has no visible marker in its label or in the text linked to it.",
    help: 'Say that the field is required in its label or linked text (for example "*" with a legend, or "required") (RGAA 11.10.1, 11.10.2).',
    nodes: toViolationNodes(hits),
  };
}

/** RGAA 11.10.5: a field with a pattern and no visible statement of the expected format. */
export async function formatHintViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const hint =
      /\(.+\)|\bformat\b|\bex\.?\s*:|\be\.g\.|\bexemple\b|\d|\bjj\b|\bmm\b|\baaaa\b|\byyyy\b/i;
    function textOf(ids: string | null): string {
      return (ids ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    }
    const found: ReturnType<typeof captureHit>[] = [];
    for (const field of Array.from(
      document.querySelectorAll<HTMLInputElement>("input[pattern]"),
    )) {
      if (found.length >= 5) break;
      const rect = field.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const text = [
        Array.from(field.labels ?? [])
          .map((label) => label.textContent ?? "")
          .join(" "),
        field.closest("label")?.textContent ?? "",
        textOf(field.getAttribute("aria-describedby")),
        field.getAttribute("title") ?? "",
      ].join(" ");
      if (!hint.test(text)) found.push(captureHit(field));
    }
    return found;
  });
  if (hits.length === 0) return null;
  return {
    id: "format-hint",
    impact: "moderate",
    description:
      "A field restricts its value with a pattern, but no visible text states the expected format.",
    help: "State the expected format (with an example) in the label or in text linked to the field (RGAA 11.10.5).",
    nodes: toViolationNodes(hits),
  };
}

/** RGAA 11.4: a label not placed where the criterion expects it. */
export async function labelPositionViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const TOLERANCE = 6;
    const found: ReturnType<typeof captureHit>[] = [];
    for (const label of Array.from(
      document.querySelectorAll<HTMLLabelElement>("label"),
    )) {
      if (found.length >= 5) break;
      const field = label.control;
      if (
        !(field instanceof HTMLInputElement) &&
        !(field instanceof HTMLSelectElement) &&
        !(field instanceof HTMLTextAreaElement)
      ) {
        continue;
      }
      if (label.contains(field)) continue;
      const l = label.getBoundingClientRect();
      const f = field.getBoundingClientRect();
      if (l.width === 0 || l.height === 0 || f.width === 0 || f.height === 0) {
        continue;
      }
      // A native control hidden behind a styled one (toggle, custom radio), or a
      // visually hidden label, is not what the person sees.
      const overlaps =
        l.left < f.right &&
        l.right > f.left &&
        l.top < f.bottom &&
        l.bottom > f.top;
      if (
        overlaps ||
        Number(getComputedStyle(field).opacity) < 0.05 ||
        l.width <= 2 ||
        l.height <= 2 ||
        f.width <= 2 ||
        f.height <= 2
      ) {
        continue;
      }
      const labelStyle = getComputedStyle(label);
      if (
        Number(labelStyle.opacity) < 0.05 ||
        /^(vertical|sideways)/.test(labelStyle.writingMode) ||
        /^(vertical|sideways)/.test(getComputedStyle(field).writingMode)
      ) {
        continue;
      }
      const rtl = labelStyle.direction === "rtl";
      const sameRow = l.top < f.bottom && l.bottom > f.top;
      const sameColumn = l.left < f.right && l.right > f.left;
      const above = l.bottom <= f.top + TOLERANCE && sameColumn;
      const below = l.top >= f.bottom - TOLERANCE && sameColumn;
      const startSide = rtl
        ? l.left >= f.right - TOLERANCE && sameRow
        : l.right <= f.left + TOLERANCE && sameRow;
      const endSide = rtl
        ? l.right <= f.left + TOLERANCE && sameRow
        : l.left >= f.right - TOLERANCE && sameRow;
      const choice =
        field instanceof HTMLInputElement &&
        (field.type === "checkbox" || field.type === "radio");
      const ok = choice ? below || endSide : above || startSide;
      if (!ok) found.push(captureHit(label));
    }
    return found;
  });
  if (hits.length === 0) return null;
  return {
    id: "label-position",
    impact: "minor",
    description:
      "A label is not next to its field in the expected place: above or before a text field, below or after a checkbox or radio.",
    help: "Place the label above or at the start of text fields, and below or at the end of checkboxes and radios (RGAA 11.4).",
    nodes: toViolationNodes(hits),
  };
}
