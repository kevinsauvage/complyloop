/** Import-free: these functions are stringified into the page. */

export function collectCaptchaCandidates(doc: Document = document): Element[] {
  // Keep in sync with CAPTCHA_CANDIDATE_SELECTORS (parity test).
  const found = new Set<Element>();
  const selectors = [
    "iframe",
    "[class*='captcha' i], [id*='captcha' i], [data-sitekey]",
    "img[alt*='captcha' i], img[src*='captcha' i]",
    "[class*='recaptcha' i], [id*='recaptcha' i]",
    "[class*='hcaptcha' i], [id*='hcaptcha' i]",
    "[class*='funcaptcha' i], [class*='imagecaptcha' i], [class*='puzzlecaptcha' i]",
    "captcha, imagecaptcha, puzzlecaptcha",
  ];
  for (const selector of selectors) {
    for (const el of doc.querySelectorAll(selector)) {
      found.add(el);
    }
  }
  return [...found];
}

export function captchaCandidateMatchText(el: Element): string {
  return `${el.outerHTML} ${el.getAttribute("src") ?? ""} ${el.getAttribute("class") ?? ""} ${el.getAttribute("id") ?? ""}`;
}

export function elementLooksLikeCaptcha(
  el: Element,
  matchesPattern: (pattern: RegExp, text: string) => boolean,
  captchaPattern: RegExp,
): boolean {
  return matchesPattern(captchaPattern, captchaCandidateMatchText(el));
}

export type CaptchaProbe = {
  matchesPattern: (pattern: RegExp, text: string) => boolean;
  collectCandidates: (doc?: Document) => Element[];
  elementLooksLikeCaptcha: (
    el: Element,
    matches: (pattern: RegExp, text: string) => boolean,
    pattern: RegExp,
  ) => boolean;
};

export function captchaProbeBootstrap(
  matchesSrc: string,
  collectSrc: string,
  matchSrc: string,
): CaptchaProbe {
  const matchesPattern = new Function("pattern", "text", matchesSrc) as (
    pattern: RegExp,
    text: string,
  ) => boolean;

  const collectCandidates = new Function(`return (${collectSrc})`)() as (
    doc?: Document,
  ) => Element[];

  const { elementLooksLikeCaptcha: looksLike } = new Function(
    `return (${matchSrc})`,
  )() as {
    elementLooksLikeCaptcha: CaptchaProbe["elementLooksLikeCaptcha"];
  };

  return {
    matchesPattern,
    collectCandidates,
    elementLooksLikeCaptcha: looksLike,
  };
}

/** DOM mirror of `isObjectRecognitionCaptchaSignal`: keep aligned. */
export function isObjectRecognitionCaptchaElement(
  el: Element,
  matchesPattern: (pattern: RegExp, text: string) => boolean,
  puzzlePattern: RegExp,
  challengePattern: RegExp,
  puzzleHosts: readonly string[],
): boolean {
  const tag = el.tagName;
  const tagLower = tag.toLowerCase();
  const cls = el.getAttribute("class") ?? "";
  const id = el.getAttribute("id") ?? "";
  const clsLower = cls.toLowerCase();
  const idLower = id.toLowerCase();

  for (const host of puzzleHosts) {
    const hostLower = host.toLowerCase();
    if (tagLower === hostLower) return true;
    // Exact class/id token only — do not substring-match inside "g-recaptcha".
    if (clsLower.split(/\s+/).includes(hostLower) || idLower === hostLower) {
      return true;
    }
  }

  const context = [
    el.outerHTML,
    el.getAttribute("src") ?? "",
    el.getAttribute("title") ?? "",
    el.getAttribute("aria-label") ?? "",
    cls,
    id,
    tag,
  ].join(" ");

  if (matchesPattern(puzzlePattern, context)) return true;

  const hasSizeOrChallengeAttr =
    el.hasAttribute("size") ||
    el.hasAttribute("challenge") ||
    el.getAttribute("data-size") !== null ||
    el.getAttribute("data-challenge") !== null;

  if (matchesPattern(challengePattern, context) && hasSizeOrChallengeAttr) {
    return true;
  }

  return false;
}

export const BROWSER_COLLECT_CAPTCHA_SRC = collectCaptchaCandidates.toString();

export const BROWSER_CAPTCHA_MATCH_SRC = `(function captchaMatchSource() {
  const captchaCandidateMatchText = (${captchaCandidateMatchText.toString()});
  const elementLooksLikeCaptcha = (${elementLooksLikeCaptcha.toString()});
  return {
    captchaCandidateMatchText: captchaCandidateMatchText,
    elementLooksLikeCaptcha: elementLooksLikeCaptcha
  };
})()`;

export const BROWSER_OBJECT_RECOGNITION_CAPTCHA_SRC = `(function objectRecognitionCaptchaSource() {
  const isObjectRecognitionCaptchaElement = (${isObjectRecognitionCaptchaElement.toString()});
  return { isObjectRecognitionCaptchaElement: isObjectRecognitionCaptchaElement };
})()`;
