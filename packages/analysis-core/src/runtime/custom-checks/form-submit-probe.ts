import type { Page } from "playwright-core";

import { withBlockedWrites } from "./block-writes.ts";
import type { CustomViolation, PartialResult } from "./types.ts";

const MAX_PROBED_FORMS = 5;

/** The form a probe submitted, kept by reference: a re-render can change its position. */
export type SubmittedFormWindow = Window & { __complyloopForm?: Element };

/** Positions of the forms worth submitting, and whether each one can be. */
function formsToProbe(): Array<{ index: number; submittable: boolean }> {
  const found: Array<{ index: number; submittable: boolean }> = [];
  document.querySelectorAll("form").forEach((form, index) => {
    const validated = form.querySelector(
      "input[required], select[required], textarea[required], input[type=email]:not([readonly]), input[type=url]:not([readonly])",
    );
    // `novalidate` means the page validates by itself, often without `required` in the markup.
    const selfValidated =
      form.hasAttribute("novalidate") &&
      !form.matches("[role=search], [role=search] *") &&
      !form.querySelector("input[type=search]") &&
      form.querySelector(
        "textarea, select, input:not([type]), input[type=text], input[type=email], input[type=password], input[type=tel], input[type=url], input[type=number], input[type=date]",
      );
    if (!validated && !selfValidated) return;
    const submit = form.querySelector(
      'button[type="submit"], input[type="submit"], button:not([type])',
    );
    found.push({
      index,
      submittable: submit !== null && form.getClientRects().length > 0,
    });
  });
  return found;
}

/** False when the page changed and the form is gone. */
export function submitForm(index: number): boolean {
  const form = document.querySelectorAll("form")[index];
  const submit = form?.querySelector<HTMLElement>(
    'button[type="submit"], input[type="submit"], button:not([type])',
  );
  if (!form || !submit) return false;
  (window as SubmittedFormWindow).__complyloopForm = form;
  submit.click();
  return true;
}

/** Runs `probe` on each form; one that could not be submitted leaves the check unverified. */
export async function probeForms(
  page: Page,
  probe: (index: number) => Promise<PartialResult>,
): Promise<PartialResult> {
  const url = page.url();
  const forms = await page.evaluate(formsToProbe);
  const testable = forms.filter((form) => form.submittable);
  let untested =
    testable.length < forms.length || testable.length > MAX_PROBED_FORMS;
  const violations: CustomViolation[] = [];
  for (const { index } of testable.slice(0, MAX_PROBED_FORMS)) {
    if (page.url() !== url) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(250);
    }
    const result = await withBlockedWrites(page, () => probe(index));
    untested ||= result.untested;
    if (result.violation) violations.push(result.violation);
  }
  const [first] = violations;
  return {
    violation: first
      ? { ...first, nodes: violations.flatMap(({ nodes }) => nodes) }
      : null,
    untested,
  };
}

export function isInvalidField(el: Element): boolean {
  if (el.getAttribute("aria-invalid") === "true") return true;
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  ) {
    return !el.checkValidity();
  }
  return false;
}
