import type { Page } from "playwright-core";

import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

/**
 * RGAA 5.7.2/5.7.5: column headers sit in a header row; row headers share a row with data.
 * Tables with merged cells are skipped.
 */
export async function tableHeaderOrientationViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const found = [];
    for (const table of document.querySelectorAll("table")) {
      const cells = [...table.querySelectorAll<HTMLTableCellElement>("th, td")];
      if (cells.some((c) => c.colSpan > 1 || c.rowSpan > 1)) continue;
      for (const row of table.rows) {
        const rowCells = [...row.cells];
        const hasData = rowCells.some((c) => c.localName === "td");
        for (const cell of rowCells) {
          const role = cell.getAttribute("role");
          const scope = cell.getAttribute("scope");
          const column =
            role === "columnheader" ||
            (cell.localName === "th" && scope === "col");
          const rowHeader =
            role === "rowheader" ||
            (cell.localName === "th" && scope === "row");
          if ((column && hasData) || (rowHeader && !hasData)) {
            if (found.length < 5) found.push(captureHit(cell));
          }
        }
      }
    }
    return found;
  });

  if (hits.length === 0) return null;
  return {
    id: "table-headers",
    impact: "serious",
    description:
      "A header declares an orientation that does not match its position in the table.",
    help: "Use scope=col (or columnheader) in a row of headers and scope=row (or rowheader) beside data cells (RGAA 5.7.2, 5.7.5).",
    nodes: toViolationNodes(hits),
  };
}
