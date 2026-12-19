import { Check } from "lucide-react";
import Link from "next/link";

import { maxRuntimePages } from "@complyloop/analysis-core/contract/assessment-limits";
import type { Project } from "@complyloop/analysis-core/contract/project-types";

import { RuntimeAuditForm } from "@/components/forms/runtime-audit-form";
import { PageActionLink } from "@/components/primitives/page-primitives";
import { PermissionNotice } from "@/components/primitives/permission-notice";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { projectPath } from "@/core/routes";
import { cn } from "@/lib/utils";

function StepIndicator({
  done,
  optional,
  stepNumber,
}: {
  done: boolean;
  optional?: boolean;
  stepNumber: number;
}) {
  return (
    <span
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
        done
          ? "bg-status-passed text-status-passed-foreground"
          : optional
            ? "border border-dashed border-border bg-muted/40 text-muted-foreground"
            : "bg-signal/15 text-signal",
      )}
    >
      {done ? <Check className="size-4" aria-hidden /> : stepNumber}
      <span className="sr-only">
        {done
          ? "Completed"
          : optional
            ? `Optional step ${stepNumber}`
            : `Step ${stepNumber}`}
      </span>
    </span>
  );
}

export function FirstAssessmentChecklist({
  project,
  canAssess,
  canConnect,
}: {
  project: Project;
  canAssess: boolean;
  canConnect: boolean;
}) {
  const previewDone = Boolean(project.runtimeBaseUrl?.trim());

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader>
        <CardTitle>First assessment checklist</CardTitle>
        <CardDescription>
          Two steps before your dashboard reflects real compliance status for
          &quot;{project.name}&quot;.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <ol className="flex flex-col gap-5">
          <li className="flex gap-3">
            <StepIndicator done={previewDone} optional stepNumber={1} />
            <div className="min-w-0 flex-1 space-y-3">
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  Live site URL{" "}
                  <span className="font-normal text-muted-foreground">
                    (optional)
                  </span>
                </p>
                <p className="text-sm text-muted-foreground">
                  {previewDone
                    ? "Live-page checks will run on your preview."
                    : "Add a live site URL so contrast, page title, landmarks, and other live-page checks can verify. Without one, the assessment is code-only."}
                </p>
              </div>
              {previewDone ? (
                <p className="text-xs font-medium text-status-passed">
                  Live site URL set — live-page checks will run.
                </p>
              ) : canConnect ? (
                <details className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
                  <summary className="cursor-pointer text-sm font-medium hover:text-foreground">
                    Set a live site URL to unlock live-page checks
                  </summary>
                  <div className="mt-3">
                    <RuntimeAuditForm
                      projectId={project.id}
                      runtimeBaseUrl={project.runtimeBaseUrl}
                      runtimeRoutes={project.runtimeRoutes}
                      maxRoutes={maxRuntimePages()}
                    />
                  </div>
                </details>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Ask an admin to set a live site URL in{" "}
                  <Link
                    href={projectPath(project.id, "settings")}
                    className="underline underline-offset-4 hover:text-foreground"
                  >
                    Settings
                  </Link>
                  .
                </p>
              )}
            </div>
          </li>

          <li className="flex gap-3">
            <StepIndicator done={false} stepNumber={2} />
            <div className="min-w-0 flex-1 space-y-2">
              <p className="text-sm font-medium">Run assessment</p>
              <p className="text-sm text-muted-foreground">
                Scan the connected repository for compliance gaps. The run
                queues and the worker picks it up — follow it on the Assessments
                tab.
                {previewDone
                  ? " Code and live-page checks will both run."
                  : " Code checks run now; add a live site URL above to unlock live-page checks."}
              </p>
              {canAssess ? (
                <PageActionLink href={projectPath(project.id, "assessments")}>
                  Go to Assessments
                </PageActionLink>
              ) : (
                <PermissionNotice>
                  View-only role — you can browse results but not run
                  assessments.
                </PermissionNotice>
              )}
            </div>
          </li>
        </ol>
      </CardContent>
    </Card>
  );
}

export function UnableToVerifyRuntimeHint({
  projectId,
  count,
  hasPreviewUrl,
  runtimeError,
}: {
  projectId: string;
  count: number;
  hasPreviewUrl: boolean;
  runtimeError?: string | null;
}) {
  if (runtimeError) {
    return (
      <div className="rounded-xl border border-status-failed/30 bg-status-failed/10 px-4 py-3 text-sm">
        <p className="text-foreground">
          <span className="font-medium">Live site audit failed</span>
          {" — "}
          <span className="text-muted-foreground">
            the page didn&apos;t load for automated checks.{" "}
            <Link
              href={projectPath(projectId, "settings")}
              className="underline underline-offset-4 hover:text-foreground"
            >
              Check live site URL settings
            </Link>
            . Live-page checks stay unable to verify until the preview loads.
          </span>
        </p>
        <details className="mt-2">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
            Technical details
          </summary>
          <p className="mt-1 font-mono text-xs break-all text-muted-foreground">
            {runtimeError}
          </p>
        </details>
      </div>
    );
  }

  if (count === 0 || hasPreviewUrl) return null;

  return (
    <p className="rounded-xl border border-status-unverifiable/30 bg-status-unverifiable/10 px-4 py-3 text-sm text-muted-foreground">
      <span className="font-medium text-foreground">
        {count} requirement{count === 1 ? "" : "s"} unable to verify
      </span>{" "}
      — set a{" "}
      <Link
        href={projectPath(projectId, "settings")}
        className="underline underline-offset-4 hover:text-foreground"
      >
        live site URL
      </Link>{" "}
      to assess live-page checks (contrast, page title, landmarks, target size,
      and similar). This is a coverage gap, not a pass.
    </p>
  );
}
