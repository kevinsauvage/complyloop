import type { ReactNode } from "react";

import { nativeSelectClass } from "@/components/forms/form-classes";
import {
  ActiveFilterChip,
  FilterField,
  SearchFilterBar,
} from "@/components/primitives/search-filter-bar";
import {
  type RequirementAiFilter,
  type RequirementFilters,
  type RequirementNeedFilter,
  requirementsFilterHref,
} from "@/core/filter-params/requirements";
import { projectPath } from "@/core/routes";

const AI_LABEL: Record<RequirementAiFilter, string> = {
  available: "AI can review it",
  undecided: "AI draft in progress or to decide",
};

const NEED_LABEL: Record<RequirementNeedFilter, string> = {
  person: "It needs a person",
  live_site: "It needs a live site or linked deployment",
};

export interface FilterOption<T extends string> {
  value: T;
  count: number;
}

export function RequirementsFilterBar({
  projectId,
  filters,
  topics,
  aiOptions,
  needOptions,
}: {
  projectId: string;
  filters: RequirementFilters;
  topics: readonly (FilterOption<string> & { label: string })[];
  aiOptions: readonly FilterOption<RequirementAiFilter>[];
  needOptions: readonly FilterOption<RequirementNeedFilter>[];
}) {
  const without = (key: keyof RequirementFilters) =>
    requirementsFilterHref(projectId, { ...filters, [key]: undefined });

  const active: { key: keyof RequirementFilters; label: string }[] = [];
  if (filters.q) active.push({ key: "q", label: `“${filters.q}”` });
  if (filters.topic) {
    const topic = topics.find(({ value }) => value === filters.topic);
    active.push({ key: "topic", label: topic?.label ?? filters.topic });
  }
  if (filters.ai) active.push({ key: "ai", label: AI_LABEL[filters.ai] });
  if (filters.need) {
    active.push({ key: "need", label: NEED_LABEL[filters.need] });
  }

  return (
    <SearchFilterBar
      action={projectPath(projectId, "requirements")}
      label="Search and filter requirements"
      inputId="requirements-q"
      placeholder="Search code, title or description…"
      defaultValue={filters.q}
      hiddenFields={{ status: filters.status }}
      submitLabel="Apply"
      filtersAlwaysVisible
      activeChips={active.map(({ key, label }) => (
        <ActiveFilterChip
          key={key}
          href={without(key)}
          clearLabel={`Clear filter ${label}`}
        >
          <span className="max-w-64 truncate">{label}</span>
        </ActiveFilterChip>
      ))}
      resetHref={requirementsFilterHref(projectId, { status: filters.status })}
    >
      <FilterSelect
        name="topic"
        label="Topic"
        anyLabel="All topics"
        value={filters.topic}
      >
        {topics.map(({ value, label, count }) => (
          <option key={value} value={value}>
            {label} ({count})
          </option>
        ))}
      </FilterSelect>
      <FilterSelect
        name="ai"
        label="AI review"
        anyLabel="Any"
        value={filters.ai}
      >
        {aiOptions.map(({ value, count }) => (
          <option key={value} value={value}>
            {AI_LABEL[value]} ({count})
          </option>
        ))}
      </FilterSelect>
      <FilterSelect
        name="need"
        label="Unable to verify because"
        anyLabel="Any reason"
        value={filters.need}
      >
        {needOptions.map(({ value, count }) => (
          <option key={value} value={value}>
            {NEED_LABEL[value]} ({count})
          </option>
        ))}
      </FilterSelect>
    </SearchFilterBar>
  );
}

function FilterSelect({
  name,
  label,
  anyLabel,
  value,
  children,
}: {
  name: string;
  label: string;
  anyLabel: string;
  value: string | undefined;
  children: ReactNode;
}) {
  const id = `requirements-${name}`;
  return (
    <FilterField id={id} label={label}>
      {/* Keyed: an uncontrolled select keeps its old choice when a chip link clears the filter. */}
      <select
        key={value ?? ""}
        id={id}
        name={name}
        defaultValue={value ?? ""}
        className={nativeSelectClass}
      >
        <option value="">{anyLabel}</option>
        {children}
      </select>
    </FilterField>
  );
}
