import { detectAll } from "tinyld";

const MIN_CHARS = 60;
const MIN_TOP_ACCURACY = 0.6;
const MAX_DECLARED_ACCURACY = 0.3;

export interface LanguageMismatch {
  declared: string;
  detected: string;
}

/**
 * Flag-only language check (RGAA 8.4.1, 8.8.1): the declared code is not the
 * one the text reads as. Short text and languages the detector does not know
 * are never judged.
 */
export function languageMismatch(
  text: string,
  declaredTag: string,
): LanguageMismatch | null {
  const declared = declaredTag.trim().toLowerCase().split("-")[0] ?? "";
  const clean = text.replace(/\s+/g, " ").trim();
  if (declared === "" || clean.length < MIN_CHARS) return null;
  const scores = detectAll(clean);
  const top = scores[0];
  if (!top || top.accuracy < MIN_TOP_ACCURACY || top.lang === declared) {
    return null;
  }
  const own = scores.find((score) => score.lang === declared);
  if (own && own.accuracy >= MAX_DECLARED_ACCURACY) return null;
  return { declared, detected: top.lang };
}
