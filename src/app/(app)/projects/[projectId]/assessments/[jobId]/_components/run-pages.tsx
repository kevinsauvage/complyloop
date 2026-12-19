"use client";

import { Check, ChevronRight, CircleHelp, X } from "lucide-react";

import { cn } from "@/lib/utils";

import type { CheckLabels, PageCheck, PageView } from "./run-view";

export type OutcomeFilter = "all" | "failed" | "review";

const OUTCOME = {
  failed: { label: "Failed", icon: X, className: "text-destructive" },
  review: { label: "To review", icon: CircleHelp, className: "text-signal" },
  passed: {
    label: "No issue found",
    icon: Check,
    className: "text-status-passed",
  },
} as const;

const PAGE_STATE: Record<PageView["state"], string> = {
  waiting: "waiting",
  checking: "checking…",
  done: "",
  failed: "could not load",
  unfinished: "did not finish",
};

export const countOf = (
  checks: readonly PageCheck[],
  outcome: PageCheck["outcome"],
) => checks.filter((check) => check.outcome === outcome).length;

function CheckRow({
  check,
  labels,
}: {
  check: PageCheck;
  labels: CheckLabels;
}) {
  const { label, icon: Icon, className } = OUTCOME[check.outcome];
  const text = labels[check.checkId];
  return (
    <li className="flex gap-2 py-1.5">
      <Icon className={cn("mt-0.5 size-4 shrink-0", className)} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap justify-between gap-x-3">
          <p className="text-sm">
            <span className="sr-only">{label}: </span>
            {text?.title}
            <span className="font-mono text-xs text-muted-foreground">
              {" · "}
              {text?.code}
            </span>
          </p>
          <span className="text-xs text-muted-foreground">
            {check.count} element{check.count === 1 ? "" : "s"}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          Looks for: {text?.description}
        </p>
      </div>
    </li>
  );
}

function Checks({
  checks,
  labels,
}: {
  checks: PageCheck[];
  labels: CheckLabels;
}) {
  // `labels` is in theme order, so grouping by its keys keeps that order.
  const themes = new Map<string, PageCheck[]>();
  for (const [checkId, { theme }] of Object.entries(labels)) {
    const check = checks.find((c) => c.checkId === checkId);
    if (check) themes.set(theme, [...(themes.get(theme) ?? []), check]);
  }
  return [...themes].map(([theme, rows]) => (
    <section key={theme} className="mt-3">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {theme}
      </h3>
      <ul>
        {rows.map((check) => (
          <CheckRow key={check.checkId} check={check} labels={labels} />
        ))}
      </ul>
    </section>
  ));
}

export function RunPages({
  pages,
  labels,
  filter,
  openIndex,
}: {
  pages: PageView[];
  labels: CheckLabels;
  filter: OutcomeFilter;
  /** While running, only this page is open; `null` opens them all. */
  openIndex: number | null;
}) {
  return (
    <ol className="divide-y divide-border/60" aria-label="Pages">
      {pages.map((page) => {
        const shown = page.checks.filter(
          (check) => filter === "all" || check.outcome === filter,
        );
        // Nothing to show means nothing to open.
        const expandable = shown.length > 0 || page.skippedProbes > 0;
        const summary = (
          <>
            <span className="flex items-center gap-1.5">
              <ChevronRight
                className={cn(
                  "size-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none",
                  !expandable && "invisible",
                )}
                aria-hidden
              />
              <span className="font-mono font-medium">
                {page.route || `Page ${page.index}`}
              </span>
            </span>
            <span className="text-xs text-muted-foreground">
              {page.state === "done"
                ? `${countOf(page.checks, "passed")} with no issue · ${countOf(page.checks, "failed")} failed · ${countOf(page.checks, "review")} to review`
                : PAGE_STATE[page.state]}
            </span>
          </>
        );
        const row =
          "flex flex-wrap items-center justify-between gap-x-4 py-3 text-sm";
        return (
          <li key={page.index}>
            {expandable ? (
              <details
                className="group"
                open={openIndex === null || openIndex === page.index}
              >
                <summary className={cn(row, "cursor-pointer")}>
                  {summary}
                </summary>
                <div className="pb-3 pl-4">
                  <Checks checks={shown} labels={labels} />
                  {page.skippedProbes > 0 ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {page.skippedProbes} test(s) could not run on this page.
                    </p>
                  ) : null}
                </div>
              </details>
            ) : (
              <div className={row}>{summary}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
