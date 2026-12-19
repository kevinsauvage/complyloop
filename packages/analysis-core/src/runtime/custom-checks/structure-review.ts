import type { Page } from "playwright-core";

import {
  pageEvaluateWithHitCapture,
  toViolationNodes,
} from "./hit-capture-evaluate.ts";
import type { CustomViolation } from "./types.ts";

/** RGAA 5.6: a table whose first row looks like a header but uses no header cell. */
export async function tableHeaderCellsViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const found: ReturnType<typeof captureHit>[] = [];
    for (const table of Array.from(document.querySelectorAll("table"))) {
      const role = table.getAttribute("role");
      if (role === "presentation" || role === "none") continue;
      if (table.querySelector("th, [role=columnheader], [role=rowheader]")) {
        continue;
      }
      const rows = Array.from(table.rows);
      const first = rows[0];
      if (!first || rows.length < 2 || first.cells.length < 2) continue;
      const bold = Array.from(first.cells).every((cell) => {
        const weight = Number.parseInt(getComputedStyle(cell).fontWeight, 10);
        return weight >= 600 || cell.querySelector("b, strong") !== null;
      });
      const inThead = first.parentElement?.localName === "thead";
      if ((bold || inThead) && found.length < 5) found.push(captureHit(table));
    }
    return found;
  });
  if (hits.length === 0) return null;
  return {
    id: "table-header-cells",
    impact: "moderate",
    description:
      "A table's first row looks like a header, but its cells are not header cells (th, columnheader).",
    help: "Mark the header cells of a data table with th or a header role (RGAA 5.6).",
    nodes: toViolationNodes(hits),
  };
}

/** RGAA 9.3: lines that start with a bullet or a number, outside list markup. */
export async function fakeListViolation(
  page: Page,
): Promise<CustomViolation | null> {
  const hits = await pageEvaluateWithHitCapture(page, (captureHit) => {
    const marker = /^\s*(?:[•·▪◦‣⁃●○■□–—-]|\*|\d{1,2}[.)])\s+\S/;
    const found: ReturnType<typeof captureHit>[] = [];
    const blocks = Array.from(
      document.querySelectorAll("p, div, td, dd, section, article, span"),
    );
    for (const el of blocks) {
      if (found.length >= 5) break;
      if (el.closest("ul, ol, menu, nav, pre, [role=list], [role=listitem]")) {
        continue;
      }
      const hasBlockChild = Array.from(el.children).some((child) =>
        /^(P|DIV|UL|OL|TABLE|SECTION|ARTICLE|LI)$/.test(child.tagName),
      );
      if (hasBlockChild) continue;
      const text = (el as HTMLElement).innerText ?? "";
      const lines = text.split("\n").filter((line) => marker.test(line));
      if (lines.length >= 2) found.push(captureHit(el));
    }
    const paragraphs = Array.from(document.querySelectorAll("p, div"));
    for (const el of paragraphs) {
      if (found.length >= 5) break;
      const next = el.nextElementSibling;
      if (!next || next.tagName !== el.tagName) continue;
      if (el.closest("ul, ol, nav, pre, [role=list]")) continue;
      const own = ((el as HTMLElement).innerText ?? "").split("\n")[0] ?? "";
      const following = ((next as HTMLElement).innerText ?? "").split("\n")[0];
      if (marker.test(own) && marker.test(following ?? "")) {
        found.push(captureHit(el));
      }
    }
    return found;
  });
  if (hits.length === 0) return null;
  return {
    id: "fake-list",
    impact: "moderate",
    description:
      "Consecutive lines start with a bullet or a number but are not in a list.",
    help: "Use ul, ol or li for lists so assistive technology announces them (RGAA 9.3).",
    nodes: toViolationNodes(hits),
  };
}
