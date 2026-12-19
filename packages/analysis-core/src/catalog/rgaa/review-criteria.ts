/**
 * Manual requirements an AI review can draft (RGAA relevance and
 * equivalence tests). Each names what to extract from the live page and the
 * question the official test asks. Media content (4.2, 4.4, 4.6), office
 * documents, scripts and session limits are not here: a page capture cannot
 * show what a video says or how a flow behaves.
 */
export type ReviewPackKind =
  | "images"
  | "captchas"
  | "frames"
  | "tables"
  | "page-title"
  | "form-fields"
  | "fieldsets"
  | "buttons"
  | "nontemporal-media"
  | "sitemap"
  | "sensory-instructions"
  | "css-content"
  | "colour-cues";

export interface ReviewCriterion {
  controlId: string;
  pack: ReviewPackKind;
  /** The question of the official test, in one sentence. */
  question: string;
  /** Looking at the image itself improves the verdict (needs a vision model). */
  vision: boolean;
}

export const REVIEW_CRITERIA: readonly ReviewCriterion[] = [
  {
    controlId: "ctl-img-alt-relevant",
    pack: "images",
    question:
      "Is each text alternative relevant: does it convey the information or function of the image, and is decorative-or-redundant content left empty?",
    vision: true,
  },
  {
    controlId: "ctl-captcha-alt",
    pack: "captchas",
    question:
      "Does each CAPTCHA alternative identify the purpose of the CAPTCHA and offer another solution?",
    vision: true,
  },
  {
    controlId: "ctl-image-description-relevant",
    pack: "images",
    question:
      "For each image that needs a detailed description, is the description relevant and complete?",
    vision: true,
  },
  {
    controlId: "ctl-frame-title-relevant",
    pack: "frames",
    question: "Does each frame title describe the content of the frame?",
    vision: false,
  },
  {
    controlId: "ctl-table-summary-relevant",
    pack: "tables",
    question:
      "Is each table summary (or description) relevant to the table it describes?",
    vision: false,
  },
  {
    controlId: "ctl-table-title-relevant",
    pack: "tables",
    question: "Does each data table title describe its content?",
    vision: false,
  },
  {
    controlId: "ctl-page-title-relevant",
    pack: "page-title",
    question: "Does the page title describe the page, and is it unique?",
    vision: false,
  },
  {
    controlId: "ctl-label-relevant",
    pack: "form-fields",
    question:
      "Does each field label tell the user what to enter in that field?",
    vision: false,
  },
  {
    controlId: "ctl-legend-relevant",
    pack: "fieldsets",
    question: "Does each fieldset legend describe the group of fields?",
    vision: false,
  },
  {
    controlId: "ctl-button-name-relevant",
    pack: "buttons",
    question: "Does each button name describe its action?",
    vision: false,
  },
  {
    controlId: "ctl-nontemporal-media-alt-relevant",
    pack: "nontemporal-media",
    question:
      "Is the text alternative of each non-temporal media (object, embed, canvas) relevant?",
    vision: false,
  },
  {
    controlId: "ctl-sitemap-relevant",
    pack: "sitemap",
    question:
      "Does the sitemap list the pages of the site with clear, relevant entries?",
    vision: false,
  },
  {
    controlId: "ctl-sensory-characteristics",
    pack: "sensory-instructions",
    question:
      "Does each instruction that mentions shape, size, position, sound or colour also give another way to identify what it points to?",
    vision: false,
  },
  {
    controlId: "ctl-sensory-rule-relevant",
    pack: "sensory-instructions",
    question:
      "Is each instruction that relies on a sensory characteristic implemented so that people who cannot perceive it still get the information?",
    vision: false,
  },
  {
    controlId: "ctl-css-disabled-content",
    pack: "css-content",
    question:
      "Is any information that appears only through CSS generated content also available in the page content?",
    vision: false,
  },
  {
    controlId: "ctl-info-not-color-only",
    pack: "colour-cues",
    question:
      "Is information conveyed by colour also available another way (text, underline, icon, pattern)?",
    vision: true,
  },
];

export function reviewCriterionFor(
  controlId: string,
): ReviewCriterion | undefined {
  return REVIEW_CRITERIA.find((criterion) => criterion.controlId === controlId);
}
