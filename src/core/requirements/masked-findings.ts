import type { Requirement } from "@complyloop/analysis-core/contract/entities";

/**
 * Timestamp of the human decision that makes a requirement sticky, or
 * `undefined` when the requirement is not sticky.
 */
export function stickyDecisionAt(requirement: Requirement): string | undefined {
  return requirement.exception?.at ?? requirement.humanPass?.at;
}
