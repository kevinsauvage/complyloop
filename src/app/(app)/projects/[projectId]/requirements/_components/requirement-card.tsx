import Link from "next/link";

import type { Requirement } from "@complyloop/analysis-core/contract/entities";
import type {
  Control,
  Project,
} from "@complyloop/analysis-core/contract/project-types";

import { RequirementStatusBadge } from "@/components/primitives/badges";
import { CopyTextButton } from "@/components/primitives/copy-text-button";
import { FormattedDateTime } from "@/components/primitives/formatted-datetime";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  determinationDisplay,
  requirementStatusDisplay,
} from "@/core/display/status";
import { findingsListHref } from "@/core/filter-params/findings";
import { unableToVerifyReasonLabel } from "@/core/findings/finding-priority";
import { projectPath } from "@/core/routes";

import { RequirementRemediationActions } from "./requirement-remediation-actions";
import { RequirementStatusAccent } from "./requirement-status-accent";
import { controlUnverifiableReason } from "./unverifiable-reason";

export function RequirementCard({
  control,
  requirement,
  openCount,
  maskedOpenCount,
  exceptionLapsed,
  canDecide,
  project,
}: {
  control: Control;
  requirement: Requirement;
  openCount: number;
  maskedOpenCount: number;
  exceptionLapsed: boolean;
  canDecide: boolean;
  project: Pick<Project, "id" | "runtimeBaseUrl">;
}) {
  const unverifiableReason =
    requirement.status === "unable_to_verify"
      ? controlUnverifiableReason(control, project)
      : null;
  const openFindingsHref =
    openCount > 0
      ? findingsListHref(project.id, { control: control.id, tab: "open" })
      : null;

  return (
    <Card
      id={`requirement-${control.id}`}
      className="relative scroll-mt-24 overflow-hidden shadow-none transition-[border-color] hover:border-signal/30 focus-within:border-signal/30 target:border-signal target:ring-1 target:ring-signal/40"
    >
      <RequirementStatusAccent status={requirement.status} />
      <CardHeader className="pb-2 pl-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-xs text-muted-foreground">
              {control.code}
              {control.secondaryCode ? ` · ${control.secondaryCode}` : ""}
            </p>
            <h3 className="mt-0.5 font-medium text-foreground">
              {control.title}
            </h3>
          </div>
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label={`Status: ${requirementStatusDisplay(requirement.status).label}, decided by: ${determinationDisplay(requirement.determination).label}`}
          >
            <RequirementStatusBadge status={requirement.status} />
            <span className="text-xs text-muted-foreground">
              Decided by{" "}
              {determinationDisplay(
                requirement.determination,
              ).label.toLowerCase()}
            </span>
          </div>
          {/* Search by code so the card is on the first page whatever the
              pagination; the hash scrolls to and highlights it. */}
          <CopyTextButton
            label="Copy link"
            icon="link"
            iconOnly
            description={control.code}
            path={`/requirements?q=${encodeURIComponent(control.code)}#requirement-${control.id}`}
          />
        </div>
        {control.description ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {control.description}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {openCount > 0 ? (
            openFindingsHref ? (
              <Link
                href={openFindingsHref}
                className="font-medium text-foreground underline underline-offset-4 hover:text-foreground"
              >
                {openCount === 1
                  ? "1 open finding"
                  : `${openCount} open findings`}
              </Link>
            ) : (
              <>
                {openCount === 1
                  ? "1 open finding"
                  : `${openCount} open findings`}
              </>
            )
          ) : (
            <>No open findings</>
          )}{" "}
          · updated <FormattedDateTime iso={requirement.updatedAt} />
        </p>
      </CardHeader>

      <CardContent className="flex flex-col gap-3 pt-0 pl-5">
        {(requirement.status === "failed" ||
          requirement.status === "needs_review") &&
        openFindingsHref ? (
          <Button size="sm" variant="outline" asChild className="w-fit">
            <Link
              href={openFindingsHref}
              aria-label={`See findings for ${control.code}`}
            >
              See findings
            </Link>
          </Button>
        ) : null}

        {unverifiableReason ? (
          <Alert className="border-status-unverifiable/30 bg-status-unverifiable/10">
            <AlertTitle className="text-sm text-foreground">
              Unable to verify
            </AlertTitle>
            <AlertDescription className="text-sm text-muted-foreground">
              {unableToVerifyReasonLabel(unverifiableReason)}
              {unverifiableReason === "needs_preview_url" ||
              unverifiableReason === "runtime_only_pending" ? (
                <span className="mt-2 block">
                  <Link
                    href={projectPath(project.id, "settings")}
                    className="text-sm font-medium text-foreground underline underline-offset-4 hover:text-foreground"
                  >
                    Set the Live site URL (runtime audit) in Settings
                  </Link>
                </span>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {maskedOpenCount > 0 ? (
          <Alert className="border-status-unverifiable/30 bg-status-unverifiable/10">
            <AlertTitle className="text-sm text-foreground">
              Passed by exception — {maskedOpenCount} open{" "}
              {maskedOpenCount === 1 ? "finding" : "findings"} since
            </AlertTitle>
            <AlertDescription className="text-sm text-muted-foreground">
              The human decision is sticky, so these findings are not counted
              against the ratio. Review or clear the exception to re-arm the
              requirement.
              {openFindingsHref ? (
                <span className="mt-2 block">
                  <Link
                    href={openFindingsHref}
                    aria-label={`Review the findings for ${control.code}`}
                    className="text-sm font-medium text-foreground underline underline-offset-4 hover:text-foreground"
                  >
                    Review the findings
                  </Link>
                </span>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        <RequirementRemediationActions
          control={control}
          requirement={requirement}
          exceptionLapsed={exceptionLapsed}
          canDecide={canDecide}
        />
      </CardContent>
    </Card>
  );
}
