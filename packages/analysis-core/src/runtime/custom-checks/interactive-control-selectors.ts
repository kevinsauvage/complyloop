export const BASIC_CONTROL_HOSTS = [
  "button",
  'input:not([type="hidden"])',
  "select",
  "textarea",
  "a[href]",
] as const;

export const CONTRAST_ARIA_ROLES = [
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
] as const;

/** Includes disabled hosts: their chrome is still visible. */
export const NON_TEXT_CONTRAST_CONTROL_SELECTOR = [
  ...BASIC_CONTROL_HOSTS,
  ...CONTRAST_ARIA_ROLES,
].join(", ");

/** Enabled only; excludes UA-sized checkbox/radio/file/range. */
export const ENHANCED_TARGET_CONTROL_SELECTOR = [
  "button:not([disabled])",
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="range"]):not([disabled])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "a[href]",
  '[role="button"]:not([aria-disabled="true"])',
].join(", ");
