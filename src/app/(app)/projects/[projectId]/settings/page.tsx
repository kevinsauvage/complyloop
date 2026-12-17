import type { Metadata } from "next";
import Link from "next/link";

import { maxRuntimePages } from "@complyloop/analysis-core/contract/assessment-limits";

import { RuntimeAuditForm } from "@/components/forms/runtime-audit-form";
import { TrackedBranchForm } from "@/components/forms/tracked-branch-form";
import { CopyButton } from "@/components/primitives/copy-button";
import {
  LedgerFact,
  LedgerStrip,
  PageContent,
  PageHeader,
  PageSection,
} from "@/components/primitives/page-primitives";
import { PermissionNotice } from "@/components/primitives/permission-notice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { projectPath } from "@/core/routes";
import { loadSettingsView } from "@/server/workspace/settings-view";

import { DefaultPresetForm } from "./_components/default-preset-form";

export const metadata: Metadata = {
  title: "Settings",
  description:
    "Project configuration: connected repository, presets, and runtime audits.",
};

export default async function SettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const view = await loadSettingsView(projectId);

  const {
    project,
    caps,
    runtimeError,
    runtimeStatus,
    githubFullName,
    repoUrl,
    defaultPresetId,
    defaultPreset,
    presets,
    runtimeOnlyCheckCount,
    branches,
  } = view;

  return (
    <>
      <PageHeader
        title="Settings"
        description={`Project configuration for "${project.name}".`}
      />

      <PageContent>
        <PageSection
          title="Project"
          description="Connected repository and assessment defaults."
        >
          <div className="surface-panel overflow-hidden rounded-xl">
            <LedgerStrip
              label="Project details"
              className="sm:grid-cols-2"
              topRule={false}
            >
              <LedgerFact label="Name">
                <p className="font-medium">{project.name}</p>
              </LedgerFact>
              {githubFullName ? (
                <LedgerFact label="GitHub repository">
                  {repoUrl ? (
                    <a
                      href={repoUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-sm text-foreground underline-offset-4 hover:underline"
                    >
                      {githubFullName}
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : (
                    <p className="font-mono">{githubFullName}</p>
                  )}
                </LedgerFact>
              ) : null}
              {project.runtimeBaseUrl ? (
                <LedgerFact label="Live site URL">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 font-mono text-sm break-all">
                      {project.runtimeBaseUrl}
                    </p>
                    <CopyButton
                      label="Copy live site URL"
                      text={project.runtimeBaseUrl}
                    />
                  </div>
                </LedgerFact>
              ) : (
                <LedgerFact label="Live site URL">
                  <p className="text-muted-foreground">
                    Not set — code checks only.{" "}
                    <Link
                      href="#preview-url"
                      className="font-medium text-foreground underline underline-offset-4"
                    >
                      Set live site URL
                    </Link>
                  </p>
                </LedgerFact>
              )}
              {defaultPreset ? (
                <LedgerFact label="Default framework scope">
                  <p className="font-medium">{defaultPreset.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {defaultPreset.controlIds.length} controls
                  </p>
                </LedgerFact>
              ) : null}
            </LedgerStrip>
            <p className="border-t border-border/60 px-5 py-3.5 text-sm sm:px-6">
              <Link
                href={projectPath(projectId, "dashboard")}
                className="font-medium text-foreground underline underline-offset-4"
              >
                Manage repositories
              </Link>
            </p>
          </div>
        </PageSection>

        <PageSection
          title="Framework scope"
          description={
            <>
              <strong className="font-semibold text-foreground">
                Applies to future assessments only — does not re-score past
                runs.
              </strong>{" "}
              The framework and level that assessments and the Requirements page
              use.
            </>
          }
        >
          <Card className="shadow-none">
            <CardContent>
              {caps.canConnect ? (
                <DefaultPresetForm
                  projectId={projectId}
                  key={defaultPresetId}
                  presets={presets}
                  defaultPresetId={defaultPresetId}
                />
              ) : (
                <PermissionNotice>
                  Changing the default preset requires an admin or owner role in
                  the active organization.
                </PermissionNotice>
              )}
            </CardContent>
          </Card>
        </PageSection>

        <PageSection
          id="preview-url"
          title="Live site URL"
          description={
            <>
              <strong className="font-semibold text-foreground">
                Applies to future assessments only — does not re-score past
                runs.
              </strong>{" "}
              The live site of your tracked branch, used for live-page checks.{" "}
              {runtimeStatus}
            </>
          }
        >
          <Card className="shadow-none">
            <CardContent className="space-y-3 text-sm">
              {runtimeError ? (
                <Alert variant="destructive">
                  <AlertTitle>Live site audit failed</AlertTitle>
                  <AlertDescription>
                    The page didn&apos;t load for automated checks — live-page
                    checks stay unable to verify until the preview loads.
                    <details className="mt-2">
                      <summary className="cursor-pointer font-medium">
                        Show technical details
                      </summary>
                      <p className="mt-1 font-mono text-xs break-all">
                        {runtimeError}
                      </p>
                    </details>
                  </AlertDescription>
                </Alert>
              ) : null}
              {/* Empty-state hint — code-only projects leave every
                  runtime-only criterion unable_to_verify until a live site URL
                  is set. */}
              {!project.runtimeBaseUrl && !runtimeError ? (
                <p className="text-sm text-muted-foreground">
                  {runtimeOnlyCheckCount} criteria need a runtime audit.{" "}
                  <Link
                    href="#preview-url"
                    className="font-medium text-foreground underline underline-offset-4"
                  >
                    Set a live site URL
                  </Link>{" "}
                  to verify them.
                </p>
              ) : null}
              {caps.canConnect ? (
                <RuntimeAuditForm
                  projectId={projectId}
                  runtimeBaseUrl={project.runtimeBaseUrl}
                  runtimeRoutes={project.runtimeRoutes}
                  maxRoutes={maxRuntimePages()}
                />
              ) : (
                <PermissionNotice>
                  Configuring the live site URL requires an admin or owner role
                  in the active organization.
                </PermissionNotice>
              )}
            </CardContent>
          </Card>
        </PageSection>

        {project.github ? (
          <PageSection
            id="tracked-branch"
            title="Tracked branch"
            description="The branch scanned and audited for this project. Defaults to the repository's default branch."
          >
            <Card className="shadow-none">
              <CardContent className="space-y-3 text-sm">
                {caps.canConnect ? (
                  <TrackedBranchForm
                    projectId={projectId}
                    trackedBranch={project.github.trackedBranch}
                    defaultBranch={project.github.defaultBranch}
                    branches={branches}
                  />
                ) : (
                  <PermissionNotice>
                    Changing the tracked branch requires an admin or owner role
                    in the active organization.
                  </PermissionNotice>
                )}
              </CardContent>
            </Card>
          </PageSection>
        ) : null}
      </PageContent>
    </>
  );
}
