import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  REQUIREMENT_STATUSES,
  type RequirementStatus,
} from "@complyloop/analysis-core/contract/statuses";

import type { RequirementFilters } from "@/core/filter-params/requirements";
import { renderWithUiProviders } from "@/test-fixtures/render-ui";

import { RequirementsStatusChips } from "./requirements-status-chips";

afterEach(() => {
  cleanup();
});

function countsOf(
  entries: Partial<Record<RequirementStatus, number>>,
): Record<RequirementStatus, number> {
  return Object.fromEntries(
    REQUIREMENT_STATUSES.map((status) => [status, entries[status] ?? 0]),
  ) as Record<RequirementStatus, number>;
}

function renderChips(
  props: Partial<{
    counts: Record<RequirementStatus, number>;
    filters: RequirementFilters;
  }> = {},
) {
  return renderWithUiProviders(
    <RequirementsStatusChips
      projectId="p1"
      counts={props.counts ?? countsOf({ failed: 12, passed: 4 })}
      filters={props.filters ?? {}}
    />,
  );
}

describe("RequirementsStatusChips", () => {
  it("links each status chip to a deep link and marks the active filter", () => {
    renderChips({ filters: { status: "failed" } });

    const failed = screen.getByRole("link", { name: /failed/i });
    expect(failed).toHaveAttribute("aria-current", "page");
    expect(failed).toHaveAttribute("href", "/projects/p1/requirements");

    const passed = screen.getByRole("link", { name: /passed/i });
    expect(passed).not.toHaveAttribute("aria-current");
    expect(passed).toHaveAttribute(
      "href",
      "/projects/p1/requirements?status=passed",
    );
  });

  it("offers an All chip that clears the filter when a status is selected", () => {
    renderChips({
      counts: countsOf({ failed: 2 }),
      filters: { status: "failed" },
    });

    const all = screen.getByRole("link", { name: /all/i });
    expect(all).toHaveAttribute("href", "/projects/p1/requirements");
  });

  it("always shows the All chip with count", () => {
    renderChips({
      counts: countsOf({ failed: 2 }),
    });

    const all = screen.getByRole("link", { name: /all/i });
    expect(all).toHaveAttribute("href", "/projects/p1/requirements");
    expect(all).toHaveAttribute("aria-current", "page");
  });

  it("keeps the other filters, and the chosen status even when nothing matches", () => {
    renderChips({
      counts: countsOf({ passed: 3 }),
      filters: { status: "failed", topic: "forms", ai: "available" },
    });

    expect(screen.getByRole("link", { name: /passed/i })).toHaveAttribute(
      "href",
      "/projects/p1/requirements?status=passed&topic=forms&ai=available",
    );
    expect(screen.getByRole("link", { name: /failed/i })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
