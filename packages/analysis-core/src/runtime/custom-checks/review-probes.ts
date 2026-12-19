import type { Page } from "playwright-core";

import {
  cssColorBackgroundViolation,
  cssHoverRevealViolation,
} from "./css-rules.ts";
import {
  formatHintViolation,
  labelPositionViolation,
  requiredFieldMarkerViolation,
} from "./forms-review.ts";
import {
  langMismatchViolation,
  langPartsMismatchViolation,
} from "./language-review.ts";
import {
  fakeListViolation,
  tableHeaderCellsViolation,
} from "./structure-review.ts";
import type { CustomViolation } from "./types.ts";
import {
  orientationContentViolation,
  textZoomViolation,
} from "./viewport-review.ts";

export interface ReviewProbe {
  id: string;
  run: (page: Page) => Promise<CustomViolation | null>;
}

/** Flag-only probes that only read the page. */
export const REVIEW_MEASUREMENT_PROBES: readonly ReviewProbe[] = [
  { id: "css-hover-reveal", run: cssHoverRevealViolation },
  { id: "css-color-background", run: cssColorBackgroundViolation },
  { id: "table-header-cells", run: tableHeaderCellsViolation },
  { id: "fake-list", run: fakeListViolation },
  { id: "required-field-marker", run: requiredFieldMarkerViolation },
  { id: "format-hint", run: formatHintViolation },
  { id: "label-position", run: labelPositionViolation },
  { id: "lang-mismatch", run: langMismatchViolation },
  { id: "lang-parts-mismatch", run: langPartsMismatchViolation },
];

/** Flag-only probes that resize the viewport or restyle the page; run after the reload. */
export const REVIEW_VIEWPORT_PROBES: readonly ReviewProbe[] = [
  { id: "orientation-content", run: orientationContentViolation },
  { id: "text-zoom", run: textZoomViolation },
];
