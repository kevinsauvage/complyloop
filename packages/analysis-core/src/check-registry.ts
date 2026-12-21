/** One entry per check; coverage tests cross-check it against the AST checks, rule maps, probes and catalog. */

import { HEURISTIC_CHECKS } from "./check-registry/heuristic.ts";
import { RUNTIME_ONLY_CHECKS } from "./check-registry/runtime-only.ts";
import { SITE_LEVEL_CHECKS } from "./check-registry/site-level.ts";
import { STANDARD_CHECKS } from "./check-registry/standard.ts";
import type { AnalyzerId } from "./contract/finding-types.ts";
import type { CheckAuthority } from "./contract/requirement-status.ts";

export interface CheckRegistration {
  id: string;
  authority: Exclude<CheckAuthority, "manual">;
  /** Runtime overrides source when it ran. */
  compositionSensitive?: boolean;
  /** Findings become `warning`, never `violation`, whatever the authority. */
  advisory?: boolean;
  /** A scoped re-scan cannot confirm or clear these; they need the full tree. */
  crossFile?: boolean;
  htmlValidateOwned?: boolean;
  packageTwinSource?: boolean;
  /** Only for site_level checks that also need runtime-only merge behaviour. */
  runtimeOnly?: boolean;
  analyzers?: readonly AnalyzerId[];
  catalogControlId: string;
}

export const CHECK_REGISTRY = [
  ...STANDARD_CHECKS,
  ...HEURISTIC_CHECKS,
  ...RUNTIME_ONLY_CHECKS,
  ...SITE_LEVEL_CHECKS,
] as const satisfies readonly CheckRegistration[];

export type CheckId = (typeof CHECK_REGISTRY)[number]["id"];

export const CHECK_IDS: readonly CheckId[] = CHECK_REGISTRY.map(
  (entry) => entry.id,
);
