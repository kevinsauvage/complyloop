import { isOneOf } from "@complyloop/analysis-core/contract/literal-sets";
import {
  REQUIREMENT_STATUSES,
  type RequirementStatus,
} from "@complyloop/analysis-core/contract/statuses";

import { type ProjectHref, projectPath } from "../routes";
import { href } from "./href";
import { firstParam, trimmedQuery } from "./params";

export function parseRequirementStatusParam(
  raw: string | string[] | undefined,
): RequirementStatus | undefined {
  const value = firstParam(raw);
  return isOneOf(REQUIREMENT_STATUSES, value) ? value : undefined;
}

/** `undecided` keeps queued drafts listed when they finish. */
export const REQUIREMENT_AI_FILTERS = ["available", "undecided"] as const;
export type RequirementAiFilter = (typeof REQUIREMENT_AI_FILTERS)[number];

export const REQUIREMENT_NEED_FILTERS = ["person", "live_site"] as const;
export type RequirementNeedFilter = (typeof REQUIREMENT_NEED_FILTERS)[number];

export interface RequirementFilters {
  status?: RequirementStatus;
  q?: string;
  topic?: string;
  ai?: RequirementAiFilter;
  need?: RequirementNeedFilter;
}

export function parseRequirementFilters(
  raw: Record<string, string | string[] | undefined>,
  topicIds: readonly string[],
): RequirementFilters {
  const ai = firstParam(raw.ai);
  const need = firstParam(raw.need);
  return {
    status: parseRequirementStatusParam(raw.status),
    q: trimmedQuery(raw.q),
    topic: topicIds.find((id) => id === firstParam(raw.topic)),
    ai: isOneOf(REQUIREMENT_AI_FILTERS, ai) ? ai : undefined,
    need: isOneOf(REQUIREMENT_NEED_FILTERS, need) ? need : undefined,
  };
}

export function requirementsFilterHref(
  projectId: string,
  filters: RequirementFilters,
): ProjectHref {
  return href(projectPath(projectId, "requirements"), { ...filters });
}

export function requirementsStatusHref(
  projectId: string,
  status?: RequirementStatus,
): ProjectHref {
  return href(projectPath(projectId, "requirements"), { status });
}
