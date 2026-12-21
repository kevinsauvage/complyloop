import type { AccessibilityCheck } from "../types.ts";
import {
  crypticContentAltCheck,
  dirChangeCheck,
  langChangeCheck,
  linkExplicitHeuristicCheck,
  metaViewportCheck,
  newWindowOnloadCheck,
  statusLiveCheck,
  textSpacingCheck,
} from "./families/behavior.ts";
import {
  accessibleAuthCheck,
  accessibleAuthEnhancedCheck,
  autocompletePurposeCheck,
  captchaAlternativeCheck,
  errorPreventionCheck,
  fieldGroupingCheck,
  fieldsetLegendCheck,
  formErrorAssociationCheck,
  inputLabelCheck,
  optgroupCheck,
  redundantEntryCheck,
} from "./families/forms.ts";
import {
  audioCaptionCheck,
  audioDescriptionOrAltCheck,
  audioDescriptionTrackCheck,
  autoplayMediaCheck,
  captionsLiveCheck,
  embedCanvasAltCheck,
  imageDetailedDescriptionCheck,
  mediaControlsPresentCheck,
  mediaKeyboardStaticCheck,
  nontemporalMediaAltCheck,
  officeDocsAltPresentCheck,
  videoCaptionCheck,
} from "./families/media.ts";
import {
  draggingCheck,
  motionActuationCheck,
  noAutoRefreshCheck,
  noBlinkMarqueeCheck,
  pointerCancellationCheck,
  pointerGestureCheck,
} from "./families/motion.ts";
import {
  buttonNameCheck,
  dialogNameCheck,
  summaryNameCheck,
  svgNameCheck,
  tabNameCheck,
} from "./families/names.ts";
import {
  blockquoteCiteCheck,
  decorativeIgnoredCheck,
  duplicateIdCheck,
  emptyThCheck,
  figureCaptionCheck,
  headingOrderCheck,
  layoutTableMarkupCheck,
  listStructureCheck,
  pAsHeadingCheck,
  tableCaptionCheck,
  tableSummaryCheck,
} from "./families/structure.ts";

export const allChecks: AccessibilityCheck[] = [
  buttonNameCheck,
  headingOrderCheck,
  inputLabelCheck,
  autoplayMediaCheck,
  duplicateIdCheck,
  formErrorAssociationCheck,
  noBlinkMarqueeCheck,
  metaViewportCheck,
  listStructureCheck,
  pointerGestureCheck,
  pointerCancellationCheck,
  motionActuationCheck,
  videoCaptionCheck,
  audioCaptionCheck,
  textSpacingCheck,
  emptyThCheck,
  dialogNameCheck,
  tabNameCheck,
  summaryNameCheck,
  pAsHeadingCheck,
  fieldsetLegendCheck,
  autocompletePurposeCheck,
  optgroupCheck,
  tableCaptionCheck,
  layoutTableMarkupCheck,
  svgNameCheck,
  figureCaptionCheck,
  newWindowOnloadCheck,
  dirChangeCheck,
  blockquoteCiteCheck,
  statusLiveCheck,
  accessibleAuthCheck,
  draggingCheck,
  redundantEntryCheck,
  tableSummaryCheck,
  imageDetailedDescriptionCheck,
  mediaControlsPresentCheck,
  nontemporalMediaAltCheck,
  embedCanvasAltCheck,
  fieldGroupingCheck,
  noAutoRefreshCheck,
  audioDescriptionTrackCheck,
  linkExplicitHeuristicCheck,
  officeDocsAltPresentCheck,
  mediaKeyboardStaticCheck,
  decorativeIgnoredCheck,
  langChangeCheck,
  crypticContentAltCheck,
  audioDescriptionOrAltCheck,
  captionsLiveCheck,
  errorPreventionCheck,
  captchaAlternativeCheck,
  accessibleAuthEnhancedCheck,
];

/** Bump when findings change for unchanged source, or reused scans at the same HEAD keep stale findings. */
export const ANALYSIS_ENGINE_VERSION = "2026.12.18.1";

export function checkRegistrySignature(): string {
  const checkIds = allChecks
    .map((check) => check.id)
    .sort()
    .join("|");
  return `${ANALYSIS_ENGINE_VERSION}#${checkIds}`;
}
