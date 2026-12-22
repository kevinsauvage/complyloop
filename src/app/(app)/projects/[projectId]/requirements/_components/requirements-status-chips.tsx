import type { RequirementStatus } from "@complyloop/analysis-core/contract/statuses";
import { REQUIREMENT_STATUS_DISPLAY_ORDER } from "@complyloop/analysis-core/contract/statuses";

import { RequirementStatusBadge } from "@/components/primitives/badges";
import { RailNavGroup } from "@/components/primitives/rail-nav";
import {
  type RequirementFilters,
  requirementsFilterHref,
} from "@/core/filter-params/requirements";

export function RequirementsStatusChips({
  projectId,
  counts,
  filters,
}: {
  projectId: string;
  counts: Record<RequirementStatus, number>;
  filters: RequirementFilters;
}) {
  const pageHref = (status?: RequirementStatus) =>
    requirementsFilterHref(projectId, { ...filters, status });
  const { status: selected, ...others } = filters;
  const isNarrowed = Object.values(others).some(Boolean);

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const hiddenCount = REQUIREMENT_STATUS_DISPLAY_ORDER.filter(
    (s) => (counts[s] ?? 0) === 0,
  ).length;

  const items = REQUIREMENT_STATUS_DISPLAY_ORDER.flatMap((status) => {
    const count = counts[status];
    const isSelected = selected === status;
    if (count === 0 && !isSelected) return [];
    return [
      {
        key: status,
        href: isSelected ? pageHref() : pageHref(status),
        label: <RequirementStatusBadge status={status} />,
        count,
        current: isSelected,
      },
    ];
  });

  return (
    <div className="flex flex-col gap-2">
      <RailNavGroup
        aria-label="Requirement status filter"
        heading="Status"
        items={[
          {
            key: "all",
            href: pageHref(),
            label: "All",
            count: total,
            current: !selected,
          },
          ...items,
        ]}
      />
      {hiddenCount > 0 ? (
        <p className="px-3 text-xs text-muted-foreground">
          No {isNarrowed ? "matching requirements" : "requirements"} in{" "}
          {hiddenCount} {hiddenCount === 1 ? "status" : "statuses"}
          {isNarrowed ? "" : " yet"}
        </p>
      ) : null}
    </div>
  );
}
