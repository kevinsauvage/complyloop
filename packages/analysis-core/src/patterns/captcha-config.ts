/**
 * `collectCaptchaCandidates` is stringified into the page and inlines these selectors;
 * `captcha-config.test.ts` asserts parity.
 */

export const CAPTCHA_COMPONENT_HOSTS = [
  "ReCAPTCHA",
  "HCaptcha",
  "Captcha",
  "Turnstile",
  "FriendlyCaptcha",
] as const;

export const PUZZLE_HOST_NAMES = [
  "Captcha",
  "ImageCaptcha",
  "PuzzleCaptcha",
] as const;

export const CAPTCHA_CANDIDATE_SELECTORS = [
  "iframe",
  "[class*='captcha' i], [id*='captcha' i], [data-sitekey]",
  "img[alt*='captcha' i], img[src*='captcha' i]",
  "[class*='recaptcha' i], [id*='recaptcha' i]",
  "[class*='hcaptcha' i], [id*='hcaptcha' i]",
  "[class*='funcaptcha' i], [class*='imagecaptcha' i], [class*='puzzlecaptcha' i]",
  "captcha, imagecaptcha, puzzlecaptcha",
] as const;
