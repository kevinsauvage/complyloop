/** Intentional gap: AST also accepts `window.confirm` in handlers; the DOM-only runtime probe does not. */

export const ERROR_PREVENTION_CONFIRM_DATA_ATTRS = [
  "data-confirm",
  "data-review-step",
  "data-confirm-submit",
] as const;

export const ERROR_PREVENTION_CONFIRM_DATASET_KEYS = [
  "confirm",
  "reviewStep",
  "confirmSubmit",
] as const;

export { CAPTCHA_COMPONENT_HOSTS } from "./captcha-config.ts";
