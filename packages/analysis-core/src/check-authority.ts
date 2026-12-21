import { CHECK_REGISTRY, type CheckRegistration } from "./check-registry.ts";
import {
  type CheckAuthority,
  type DerivationFinding,
  deriveRequirementStatus,
} from "./contract/requirement-status.ts";
import type { RequirementStatus } from "./contract/statuses.ts";

const REGISTRY_BY_ID = new Map<string, CheckRegistration>(
  CHECK_REGISTRY.map((entry) => [entry.id, entry] as const),
);

const entryFor = (checkId: string): CheckRegistration | undefined =>
  REGISTRY_BY_ID.get(checkId);

export const isHtmlValidateOwnedCheck = (checkId: string): boolean =>
  Boolean(entryFor(checkId)?.htmlValidateOwned);

export const isCompositionSensitiveCheck = (checkId: string): boolean =>
  Boolean(entryFor(checkId)?.compositionSensitive);

/** Narrower than `isCompositionSensitiveCheck`; the two sets evolve independently. */
export const requiresFullTreeScan = (checkId: string): boolean =>
  Boolean(entryFor(checkId)?.crossFile);

export const isRuntimeOnlyCheck = (checkId: string): boolean => {
  const entry = entryFor(checkId);
  return Boolean(
    entry && (entry.authority === "runtime_only" || entry.runtimeOnly),
  );
};

export const isHeuristicCheck = (checkId: string): boolean =>
  entryFor(checkId)?.authority === "heuristic";

/** Advisory findings are never a `violation`: adapters downgrade them to `warning`. */
export const isAdvisoryCheck = (checkId: string): boolean =>
  Boolean(entryFor(checkId)?.advisory);

export const isRegisteredCheck = (checkId: string): boolean =>
  entryFor(checkId) !== undefined;

export const isPackageTwinSourceCheck = (checkId: string): boolean =>
  Boolean(entryFor(checkId)?.packageTwinSource);

/**
 * Precedence is the contract: site_level needs ≥2 routes, runtime_only needs a live audit,
 * heuristic never passes on an empty scan.
 */
export function authorityForCheck(checkId: string): CheckAuthority {
  return entryFor(checkId)?.authority ?? "standard";
}

export interface CheckAuditInput {
  runtimeRan?: boolean;
  siteLevelChecksRan?: boolean;
  htmlValidateRan?: boolean;
  applicabilityFacts?: ReadonlyMap<string, string>;
  filesScanned?: number;
  failedCheckIds?: ReadonlySet<string>;
}

export function deriveStatusForCheck(
  checkId: string | null,
  openFindings: ReadonlyArray<DerivationFinding>,
  audit?: CheckAuditInput,
): RequirementStatus {
  return deriveRequirementStatus({
    authority: checkId === null ? "manual" : authorityForCheck(checkId),
    openFindings,
    audit: {
      runtimeRan: audit?.runtimeRan,
      siteLevelChecksRan: audit?.siteLevelChecksRan,
      htmlValidateRequired:
        checkId !== null && isHtmlValidateOwnedCheck(checkId),
      htmlValidateRan: audit?.htmlValidateRan,
      applicabilityConfirmed:
        checkId !== null && Boolean(audit?.applicabilityFacts?.has(checkId)),
      probeFailed:
        checkId !== null && Boolean(audit?.failedCheckIds?.has(checkId)),
      filesScanned: audit?.filesScanned,
    },
  });
}

/** Never authoritative, so an empty heuristic scan can never pass. */
export const HEURISTIC_RUNTIME_DOWNGRADE = {
  kind: "warning",
  severity: "moderate",
  confidence: "medium",
} as const;
