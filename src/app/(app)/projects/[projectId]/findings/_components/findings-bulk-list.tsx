"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { engineFor } from "@complyloop/analysis-core/contract/finding-types";
import { formatLocationRef } from "@complyloop/analysis-core/contract/location";
import type { Severity } from "@complyloop/analysis-core/contract/statuses";

import { StatefulActionForm } from "@/components/forms/stateful-action-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  engineDisplay,
  remediationStatusDisplay,
  severityDisplay,
} from "@/core/display/status";
import {
  findingDetailHref,
  type FindingListParams,
  findingsListHref,
} from "@/core/filter-params/findings";
import { canBulkApproveRemediation } from "@/core/requirements/remediation-lifecycle";
import { cn } from "@/lib/utils";
import {
  bulkApproveRemediationsAction,
  bulkDismissFindingsAction,
} from "@/server/actions/remediation";

import { DismissFindingFields } from "./dismiss-finding-fields";
import type { FindingListItem } from "./finding-list-items";

type BulkRowProps = {
  projectId: string;
  finding: FindingListItem["finding"];
  control: FindingListItem["control"];
  remediationStatus: FindingListItem["remediationStatus"];
  isSelected: boolean;
  canRemediate: boolean;
  listParams: FindingListParams;
  onToggle: (id: string) => void;
};

function severityDotClass(severity: Severity): string {
  switch (severity) {
    case "critical":
      return "bg-status-failed";
    case "serious":
      return "bg-status-failed/70";
    case "moderate":
      return "bg-status-review";
    case "minor":
      return "bg-muted-foreground/40";
  }
}

function FindingsBulkRowContent({
  projectId,
  finding,
  control,
  remediationStatus,
  isSelected,
  canRemediate,
  listParams,
  onToggle,
}: BulkRowProps) {
  const checkboxId = `finding-select-${finding.id}`;
  const severityLabel = severityDisplay(finding.severity).label;
  const remediationLabel = remediationStatusDisplay(remediationStatus).label;
  const engineLabel = engineDisplay(engineFor(finding)).label;
  return (
    <div
      className={cn(
        "group flex gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-none transition-[background-color,border-color]",
        "hover:border-signal/40 hover:bg-accent/30",
        isSelected && "border-signal/50 bg-signal/5",
      )}
    >
      {canRemediate ? (
        <div className="pt-1">
          <input
            id={checkboxId}
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggle(finding.id)}
            className="size-4 rounded border-input accent-signal"
            aria-label={`Select ${control.code} at ${formatLocationRef(finding.location)}`}
          />
        </div>
      ) : null}
      <Link
        href={findingDetailHref(projectId, finding.id, listParams)}
        prefetch={false}
        className="min-w-0 flex-1 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex items-baseline gap-2">
          <span
            aria-hidden
            className={cn(
              "size-2 shrink-0 translate-y-[-1px] rounded-full",
              severityDotClass(finding.severity),
            )}
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium group-hover:underline">
            {control.code} — {control.title}
          </span>
          <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
            {severityLabel} · {remediationLabel}
          </span>
        </span>
        <span className="mt-1 line-clamp-2 block text-sm text-muted-foreground">
          {finding.reason}
        </span>
        <span className="mt-1 block truncate font-mono text-xs text-muted-foreground">
          {formatLocationRef(finding.location)} · {engineLabel}
        </span>
      </Link>
      <Link
        href={findingsListHref(projectId, {
          ...listParams,
          page: 1,
          hide: [...(listParams.hide ?? []), finding.controlId],
        })}
        prefetch={false}
        className="shrink-0 self-start rounded-md px-2 py-1 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Hide rule ${control.code} from this list`}
      >
        Hide rule
      </Link>
    </div>
  );
}

export function FindingsBulkList({
  projectId,
  items,
  canRemediate,
  listParams,
}: {
  projectId: string;
  items: FindingListItem[];
  canRemediate: boolean;
  listParams: FindingListParams;
}) {
  const selectAllId = useId();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [showDismiss, setShowDismiss] = useState(false);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const allIds = items.map((item) => item.finding.id);
  // Picks survive a page or filter change, but only rows on screen may be acted on.
  const selected = new Set(allIds.filter((id) => picked.has(id)));
  const allSelected =
    allIds.length > 0 && allIds.every((id) => selected.has(id));
  const someSelected = selected.size > 0 && !allSelected;
  const selectedCount = selected.size;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
  }, [someSelected]);
  const approvableIds = items
    .filter((item) =>
      canBulkApproveRemediation(
        item.finding,
        item.remediationStatus,
        item.suggestion,
      ),
    )
    .filter((item) => selected.has(item.finding.id))
    .map((item) => item.finding.id);

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setPicked(allSelected ? new Set() : new Set(allIds));
  }

  return (
    <div className="flex flex-col gap-3" aria-busy={false}>
      <p aria-live="polite" className="sr-only">
        {selectedCount === 0
          ? "No findings selected"
          : `${selectedCount} finding${selectedCount === 1 ? "" : "s"} selected`}
      </p>
      {canRemediate && items.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Bulk actions apply to this page only.
        </p>
      ) : null}
      {canRemediate && items.length > 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border/70 bg-muted/20 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <input
              ref={selectAllRef}
              id={selectAllId}
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="size-4 rounded border-input accent-signal"
              aria-label="Select all findings on this page"
            />
            <Label htmlFor={selectAllId} className="text-xs font-medium">
              {selectedCount > 0
                ? `${selectedCount} selected`
                : "Select findings"}
            </Label>
          </div>

          {selectedCount > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {approvableIds.length > 0 ? (
                <StatefulActionForm
                  action={bulkApproveRemediationsAction}
                  submitLabel={`Approve guidance (${approvableIds.length})`}
                  pendingLabel="Approving…"
                  size="sm"
                  variant="default"
                  confirmMessage={`Approve ${approvableIds.length} suggestion${approvableIds.length === 1 ? "" : "s"}?`}
                  onSuccess={() => setPicked(new Set())}
                >
                  {approvableIds.map((id) => (
                    <input
                      key={id}
                      type="hidden"
                      name="findingIds"
                      value={id}
                    />
                  ))}
                </StatefulActionForm>
              ) : (
                <span className="flex items-center gap-2">
                  <Button type="button" size="sm" variant="default" disabled>
                    Approve (suggestions only)
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    Only findings with a generated suggestion — live-page
                    findings or source findings with a deterministic fix — can
                    be approved in bulk.
                  </span>
                </span>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowDismiss(true)}
                aria-expanded={showDismiss}
                aria-haspopup="dialog"
              >
                Dismiss…
              </Button>
              <Dialog open={showDismiss} onOpenChange={setShowDismiss}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>
                      Dismiss {selectedCount} finding
                      {selectedCount === 1 ? "" : "s"}
                    </DialogTitle>
                    <DialogDescription>
                      Reason and note are kept as evidence.
                    </DialogDescription>
                  </DialogHeader>
                  <StatefulActionForm
                    action={bulkDismissFindingsAction}
                    submitLabel={`Dismiss ${selectedCount} finding${selectedCount === 1 ? "" : "s"}`}
                    pendingLabel="Dismissing…"
                    variant="destructive"
                    size="sm"
                    className="flex flex-col gap-3"
                    confirmMessage={`Dismiss ${selectedCount} finding${selectedCount === 1 ? "" : "s"}? Reason and note are kept as evidence.`}
                    confirmTitle="Dismiss findings"
                    onSuccess={() => {
                      setShowDismiss(false);
                      setPicked(new Set());
                      requestAnimationFrame(() =>
                        selectAllRef.current?.focus(),
                      );
                    }}
                  >
                    {[...selected].map((id) => (
                      <input
                        key={id}
                        type="hidden"
                        name="findingIds"
                        value={id}
                      />
                    ))}
                    <DismissFindingFields
                      reasonId="bulk-dismiss-reason"
                      noteId="bulk-dismiss-note"
                    />
                  </StatefulActionForm>
                </DialogContent>
              </Dialog>
            </div>
          ) : null}
        </div>
      ) : null}

      <ul className="flex flex-col gap-2" aria-label="Findings">
        {items.map(({ finding, control, remediationStatus }) => (
          <li key={finding.id}>
            <FindingsBulkRowContent
              projectId={projectId}
              finding={finding}
              control={control}
              remediationStatus={remediationStatus}
              isSelected={selected.has(finding.id)}
              canRemediate={canRemediate}
              listParams={listParams}
              onToggle={toggle}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
