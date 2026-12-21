import {
  CAPTCHA_WITH_CHALLENGE,
  matchesMultilingual,
  PUZZLE_CAPTCHA,
  PUZZLE_HOSTS,
} from "./multilingual.ts";

export { PUZZLE_HOST_NAMES } from "./captcha-config.ts";

export interface ObjectRecognitionCaptchaSignal {
  tagName: string;
  contextText: string;
  hasSizeOrChallengeAttr: boolean;
}

/** The runtime DOM mirror in captcha-candidates.ts must match this. */
export function isObjectRecognitionCaptchaSignal(
  signal: ObjectRecognitionCaptchaSignal,
): boolean {
  if (PUZZLE_HOSTS.has(signal.tagName)) return true;

  if (matchesMultilingual(PUZZLE_CAPTCHA, signal.contextText)) return true;

  if (
    matchesMultilingual(CAPTCHA_WITH_CHALLENGE, signal.contextText) &&
    signal.hasSizeOrChallengeAttr
  ) {
    return true;
  }

  return false;
}
