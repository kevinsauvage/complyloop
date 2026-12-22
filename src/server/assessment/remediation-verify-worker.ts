import "server-only";

import type { CheckAuditInput } from "@complyloop/analysis-core/check-authority";
import { isHtmlValidateOwnedCheck } from "@complyloop/analysis-core/check-authority";
import type { CheckId } from "@complyloop/analysis-core/check-registry";
import { SITE_VERIFY_TIMEOUT_MS } from "@complyloop/analysis-core/contract/assessment-limits";
import type {
  Finding,
  Remediation,
} from "@complyloop/analysis-core/contract/entities";
import { formatLocationRef } from "@complyloop/analysis-core/contract/location";
import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";
import {
  runtimeViolationVerification,
  scanRuntime,
} from "@complyloop/analysis-core/runtime/scan";
import { DEFAULT_THEME_CONDITIONS } from "@complyloop/analysis-core/runtime/theme-conditions";
import { getDrizzle } from "@complyloop/db/postgres";
import {
  insertEvidence,
  insertEvidenceRecords,
} from "@complyloop/db/repo/evidence";
import { getFindingById, upsertFindings } from "@complyloop/db/repo/findings";
import { getProjectById } from "@complyloop/db/repo/projects";
import {
  getRemediationByFindingId,
  upsertRemediations,
} from "@complyloop/db/repo/remediations";
import { upsertRequirements } from "@complyloop/db/repo/requirements";

import { advanceRemediation } from "@/core/requirements/remediation-lifecycle";

import { reportWarning } from "../observability";
import { withProjectLockForWorker } from "../workspace/db";
import { sameInstance } from "./assessment-findings";
import { refreshRequirementsForControls } from "./assessment-status";
import {
  remediationEvidenceDetail,
  remediationEvidenceSummary,
} from "./remediation-evidence";

/** Not in the server action: it traced `playwright-core` (~80 MB) into the Vercel function. */

const STILL_FAILING_VERIFY_MESSAGE =
  "Still failing — the finding is still detected at this location.";
const PREVIEW_UNREACHABLE_MESSAGE =
  "Preview unreachable — check live site URL.";
const NO_PAGES_SCANNED_MESSAGE = "No pages scanned — check preview routes.";
const SITE_CHECKS_NOT_RUN_MESSAGE = "Site checks did not run.";
const SITE_VERIFY_TIMEOUT_MESSAGE =
  "Verification timed out — the preview may be slow. Try again.";

class SiteVerifyTimeoutError extends Error {
  constructor() {
    super("Site verify scan timed out.");
    this.name = "SiteVerifyTimeoutError";
  }
}

/** Only the finding's own pages. On timeout the caller fails closed. */
async function scanSiteFindingForVerify(input: {
  runtimeBaseUrl?: string;
  runtimeRoutes?: string[];
  findingPages: string[];
}): Promise<Awaited<ReturnType<typeof scanRuntime>>> {
  const routes =
    input.findingPages.length > 0
      ? input.findingPages
      : (input.runtimeRoutes ?? []);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = new AbortController();
  try {
    return await Promise.race([
      scanRuntime({
        signal: abort.signal,
        runtimeBaseUrl: input.runtimeBaseUrl,
        runtimeRoutes: routes,
        browserConditions: DEFAULT_THEME_CONDITIONS,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeout = new SiteVerifyTimeoutError();
          reject(timeout);
          abort.abort(timeout);
        }, SITE_VERIFY_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    if (error instanceof SiteVerifyTimeoutError) {
      return {
        findings: [],
        pagesScanned: 0,
        error: SITE_VERIFY_TIMEOUT_MESSAGE,
      };
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface VerifyVerdict {
  present: boolean;
  /** False = page never observed; the verdict is a fail-closed default. */
  conclusive: boolean;
  engine: "runtime" | "site";
  note: string;
  stillFailingMessage?: string;
  audit: CheckAuditInput;
}

async function computeVerifyVerdict(
  finding: Finding,
  project: { runtimeBaseUrl?: string; runtimeRoutes?: string[] },
): Promise<VerifyVerdict> {
  const location = finding.location;
  switch (location.kind) {
    case "source":
      // Defence in depth: the enqueue path already refuses source findings.
      throw new PublicError(
        "Source findings are verified by merging the draft pull request and re-assessing.",
      );
    case "dom": {
      const verdict = await runtimeViolationVerification(
        {
          checkId: finding.checkId as CheckId,
          location,
        },
        undefined,
        // Same conditions as detection, or a dark-mode-only defect re-audits clean.
        { browserConditions: DEFAULT_THEME_CONDITIONS },
      );
      return {
        present: verdict.present,
        conclusive: verdict.conclusive,
        engine: "runtime",
        note: "Runtime re-audit found no remaining finding on the page",
        audit: { runtimeRan: true },
      };
    }
    case "site": {
      const result = await scanSiteFindingForVerify({
        runtimeBaseUrl: project.runtimeBaseUrl,
        runtimeRoutes: project.runtimeRoutes,
        findingPages: location.pages,
      });
      const verifyTimedOut = result.error === SITE_VERIFY_TIMEOUT_MESSAGE;
      // One unobserved page is enough: the finding may still be there.
      const previewUnreachable =
        !verifyTimedOut &&
        (Boolean(result.error) || Boolean(result.pageFailures?.length));
      const present =
        verifyTimedOut ||
        previewUnreachable ||
        result.pagesScanned === 0 ||
        result.siteLevelChecksRan !== true ||
        result.findings.some((raw) => sameInstance(finding, raw));
      const stillFailingMessage = verifyTimedOut
        ? SITE_VERIFY_TIMEOUT_MESSAGE
        : previewUnreachable
          ? PREVIEW_UNREACHABLE_MESSAGE
          : result.pagesScanned === 0
            ? NO_PAGES_SCANNED_MESSAGE
            : result.siteLevelChecksRan !== true
              ? SITE_CHECKS_NOT_RUN_MESSAGE
              : STILL_FAILING_VERIFY_MESSAGE;
      return {
        present,
        conclusive:
          !verifyTimedOut &&
          !previewUnreachable &&
          result.pagesScanned > 0 &&
          result.siteLevelChecksRan === true &&
          (!isHtmlValidateOwnedCheck(finding.checkId) ||
            result.htmlValidateRan === true),
        engine: "site",
        note: "Runtime re-audit found no remaining site-level finding",
        stillFailingMessage,
        audit: {
          runtimeRan: true,
          siteLevelChecksRan: result.siteLevelChecksRan,
          htmlValidateRan: result.htmlValidateRan,
        },
      };
    }
    default: {
      const _exhaustive: never = location;
      throw new Error(`Unhandled finding location: ${String(_exhaustive)}`);
    }
  }
}
/** "Still failing" is a recorded outcome, not a job failure. Writes are targeted and read under the lock. */
export async function runRemediationVerifyJob(
  findingId: string,
): Promise<void> {
  const drizzle = await getDrizzle();
  const finding = await getFindingById(drizzle, findingId);
  if (!finding) {
    throw new Error(`Remediation verify job: unknown finding ${findingId}.`);
  }
  const project = await getProjectById(drizzle, finding.projectId);
  if (!project) {
    throw new Error(
      `Remediation verify job: unknown project ${finding.projectId}.`,
    );
  }
  const verdict = await computeVerifyVerdict(finding, project);

  await withProjectLockForWorker(finding.projectId, async (tx) => {
    const live = await getFindingById(tx, findingId);
    if (!live) return;
    const remediation = await getRemediationByFindingId(tx, findingId);
    if (!remediation || remediation.status !== "implemented") {
      // A concurrent write already advanced it, or there is nothing to
      // verify (dismissed / removed).
      return;
    }
    // Re-validate under the lock: dismissed findings are never verifiable, nor a drifted location.
    if (
      (live.status !== "open" && live.status !== "resolved") ||
      !sameInstance(finding, live)
    ) {
      reportWarning("Skipping verify apply: finding changed during re-audit.", {
        code: "remediation_verify_finding_changed",
        findingId,
      });
      return;
    }

    // Re-read under the lock: a preset change during the re-audit would make the refresh a silent no-op.
    const liveProject =
      (await getProjectById(tx, finding.projectId)) ?? project;

    if (verdict.present) {
      if (!verdict.conclusive) {
        // An unobserved page records the attempt without re-opening the finding or deriving a status.
        await recordInconclusiveVerify(tx, live, verdict.stillFailingMessage);
        return;
      }
      await applyStillFailing(tx, liveProject, live, verdict);
      return;
    }
    await applyVerified(tx, liveProject, live, remediation, verdict);
  });
}

type ProjectTxDb = Parameters<typeof upsertFindings>[0];

/** A resolved finding proven live again is re-opened; the reason rides on the evidence `note`. */
async function applyStillFailing(
  tx: ProjectTxDb,
  project: Project,
  finding: Finding,
  verdict: VerifyVerdict,
): Promise<void> {
  const note =
    verdict.stillFailingMessage ??
    "Verification failed: the finding is still detected on the page.";
  if (finding.status === "resolved") {
    await upsertFindings(tx, [
      { ...finding, status: "open", resolvedNote: undefined },
    ]);
  }
  await insertEvidence(tx, {
    kind: "remediation_verification_failed",
    summary: `Verification failed for ${finding.checkId} at ${formatLocationRef(finding.location)}`,
    projectId: finding.projectId,
    controlId: finding.controlId,
    findingId: finding.id,
    detail: remediationEvidenceDetail({ note }),
  });
  // A proven regression left at `passed` is the claim this loop exists to prevent.
  const refreshed = await refreshRequirementsForControls(
    tx,
    project,
    [finding.controlId],
    {
      runtimeRan: verdict.audit.runtimeRan,
      siteLevelChecksRan: verdict.audit.siteLevelChecksRan,
      htmlValidateRan: verdict.audit.htmlValidateRan,
      holdUnableToVerify: true,
    },
  );
  await upsertRequirements(tx, refreshed.requirements);
  await insertEvidenceRecords(tx, refreshed.evidence);
}

async function recordInconclusiveVerify(
  tx: ProjectTxDb,
  finding: Finding,
  stillFailingMessage?: string,
): Promise<void> {
  await insertEvidence(tx, {
    kind: "remediation_verification_failed",
    summary: `Verification could not run for ${finding.checkId} at ${formatLocationRef(finding.location)}`,
    projectId: finding.projectId,
    controlId: finding.controlId,
    findingId: finding.id,
    detail: remediationEvidenceDetail({
      note:
        stillFailingMessage ??
        "The re-audit could not observe the page; the finding and its requirement were left unchanged.",
    }),
  });
}

async function applyVerified(
  tx: ProjectTxDb,
  project: Project,
  live: Finding,
  remediation: Remediation,
  verdict: VerifyVerdict,
): Promise<void> {
  const alreadyResolved = live.status === "resolved";
  if (!alreadyResolved) {
    await upsertFindings(tx, [
      {
        ...live,
        status: "resolved",
        resolvedNote: "Fix verified by re-running the runtime audit.",
      },
    ]);
  }
  await upsertRemediations(tx, [advanceRemediation(remediation, "verified")]);
  await insertEvidence(tx, {
    kind: "remediation_verified",
    summary: remediationEvidenceSummary("verified", live),
    projectId: live.projectId,
    controlId: live.controlId,
    findingId: live.id,
    detail: remediationEvidenceDetail({
      engine: verdict.engine,
      note: verdict.note,
    }),
  });

  // The resolved finding is excluded; other open findings and a sticky decision still hold.
  const refreshed = await refreshRequirementsForControls(
    tx,
    project,
    [live.controlId],
    {
      runtimeRan: verdict.audit.runtimeRan,
      siteLevelChecksRan: verdict.audit.siteLevelChecksRan,
      htmlValidateRan: verdict.audit.htmlValidateRan,
      holdUnableToVerify: true,
    },
  );
  await upsertRequirements(tx, refreshed.requirements);
  await insertEvidenceRecords(tx, refreshed.evidence);
}
