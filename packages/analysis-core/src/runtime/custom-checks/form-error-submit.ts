import type { Page } from "playwright-core";

import {
  probeForms,
  submitForm,
  type SubmittedFormWindow,
} from "./form-submit-probe.ts";
import { type CapturedHit } from "./hit-capture.ts";
import { pageEvaluateWithHitCapture } from "./hit-capture-evaluate.ts";
import type { PartialResult } from "./types.ts";

export function formErrorSubmitViolation(page: Page): Promise<PartialResult> {
  return probeForms(page, (index) => submitAndInspect(page, index));
}

async function submitAndInspect(
  page: Page,
  index: number,
): Promise<PartialResult> {
  if (!(await page.evaluate(submitForm, index))) {
    return { violation: null, untested: true };
  }
  await page.waitForTimeout(150);

  const { hits, judged } = await pageEvaluateWithHitCapture(
    page,
    (captureHit, { maxNodes }) => {
      const form = (window as SubmittedFormWindow).__complyloopForm;
      if (!form?.isConnected) {
        return { hits: [] as CapturedHit[], judged: false };
      }

      function isAssociated(field: Element): boolean {
        const ids = [
          field.getAttribute("aria-describedby"),
          field.getAttribute("aria-errormessage"),
        ].flatMap((value) => (value ?? "").split(/\s+/).filter(Boolean));
        return ids.some((id) =>
          Boolean(document.getElementById(id)?.textContent?.trim()),
        );
      }

      // Browser-rejected fields show a native message exposed to AT; only `aria-invalid` custom UI needs association.
      const flagged = Array.from(
        form.querySelectorAll("[aria-invalid='true']"),
      );
      return {
        hits: flagged
          .filter((field) => !isAssociated(field))
          .slice(0, maxNodes)
          .map((field) => captureHit(field)),
        // With native validation off and no field marked invalid, nothing says how errors show.
        judged: flagged.length > 0 || !form.hasAttribute("novalidate"),
      };
    },
    { maxNodes: 5 },
  );

  if (hits.length === 0) return { violation: null, untested: !judged };

  return {
    untested: false,
    violation: {
      id: "form-error-association",
      impact: "serious",
      description:
        "Form validation errors after submit are not programmatically associated with their fields.",
      help: "Associate error text with aria-describedby or aria-errormessage (WCAG 3.3.1 / RGAA 11.10).",
      nodes: hits.map((hit) => ({
        html: hit.html,
        target: [hit.selector],
        failureSummary:
          "After submit, this invalid field has no programmatic association to visible error text (aria-describedby / aria-errormessage).",
      })),
    },
  };
}
