import type { Page } from "playwright-core";

import { languageMismatch } from "../language-detect.ts";
import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

const MAX_TEXT = 4000;

interface LanguageSample {
  lang: string;
  text: string;
  hit: Parameters<typeof toViolationNodes>[0][number];
}

async function collectSamples(
  page: Page,
  scope: "document" | "parts",
): Promise<LanguageSample[]> {
  return pageEvaluateWithHitCapture(
    page,
    (captureHit, { scope: mode, max }) => {
      const samples: Array<{
        lang: string;
        text: string;
        hit: ReturnType<typeof captureHit>;
      }> = [];
      if (mode === "document") {
        const root = document.documentElement;
        const lang = root.getAttribute("lang") ?? "";
        const parts = Array.from(document.body.querySelectorAll("[lang]"));
        const text = Array.from(
          document.body.querySelectorAll("p, li, h1, h2, h3, td"),
        )
          .filter((el) => !parts.some((part) => part.contains(el)))
          .map((el) => (el as HTMLElement).innerText ?? "")
          .join(" ")
          .slice(0, max);
        if (lang && text) samples.push({ lang, text, hit: captureHit(root) });
      } else {
        for (const el of Array.from(document.body.querySelectorAll("[lang]"))) {
          if (samples.length >= 20) break;
          const lang = el.getAttribute("lang") ?? "";
          const text = ((el as HTMLElement).innerText ?? "").slice(0, max);
          if (lang && text) samples.push({ lang, text, hit: captureHit(el) });
        }
      }
      return samples;
    },
    { scope, max: MAX_TEXT },
  );
}

function violationFor(
  id: "lang-mismatch" | "lang-parts-mismatch",
  samples: LanguageSample[],
  help: string,
): CustomViolation | null {
  const mismatched = samples.filter(
    (sample) => languageMismatch(sample.text, sample.lang) !== null,
  );
  if (mismatched.length === 0) return null;
  return {
    id,
    impact: "moderate",
    description:
      "The declared language code does not match the language the text appears to be in.",
    help,
    nodes: toViolationNodes(mismatched.slice(0, 5).map((sample) => sample.hit)),
  };
}

/** RGAA 8.4.1: the page language code matches the page text. Flag only. */
export async function langMismatchViolation(
  page: Page,
): Promise<CustomViolation | null> {
  return violationFor(
    "lang-mismatch",
    await collectSamples(page, "document"),
    "Check that the lang attribute of <html> is the language of the page (RGAA 8.4.1).",
  );
}

/** RGAA 8.8.1: the code of a passage in another language matches its text. Flag only. */
export async function langPartsMismatchViolation(
  page: Page,
): Promise<CustomViolation | null> {
  return violationFor(
    "lang-parts-mismatch",
    await collectSamples(page, "parts"),
    "Check that each lang attribute is the language of its passage (RGAA 8.8.1).",
  );
}
