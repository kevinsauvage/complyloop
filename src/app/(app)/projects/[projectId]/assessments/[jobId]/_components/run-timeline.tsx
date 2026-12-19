"use client";

import { Check, Circle, LoaderCircle, Minus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { FormattedDateTime } from "@/components/primitives/formatted-datetime";
import { Button } from "@/components/ui/button";
import {
  type AssessmentJobEvent,
  assessmentJobEventSchema,
} from "@/core/assessment/assessment-job-events";
import {
  type AssessmentJob,
  assessmentJobsResponseSchema,
} from "@/core/assessment/assessment-jobs";
import { cn } from "@/lib/utils";

import { countOf, type OutcomeFilter, RunPages } from "./run-pages";
import { buildRunView, type CheckLabels, type StageView } from "./run-view";

const POLL_MS = 3_000;

const responseSchema = z.object({
  job: assessmentJobsResponseSchema.shape.jobs.element.nullable(),
  events: z.array(assessmentJobEventSchema),
});

const STAGE_ICON = {
  done: { icon: Check, className: "text-status-passed" },
  running: { icon: LoaderCircle, className: "animate-spin text-signal" },
  failed: { icon: X, className: "text-destructive" },
  pending: { icon: Circle, className: "text-muted-foreground/50" },
  skipped: { icon: Minus, className: "text-muted-foreground/50" },
} as const;

const FILTERS: Array<{ id: OutcomeFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "failed", label: "Failed" },
  { id: "review", label: "To review" },
];

function Stages({ stages, note }: { stages: StageView[]; note: string }) {
  return (
    <ol className="flex flex-col gap-1.5" aria-label="Run steps">
      {stages.map((stage) => {
        const { icon: Icon, className } = STAGE_ICON[stage.state];
        return (
          <li key={stage.id} className="flex items-center gap-2 text-sm">
            <Icon className={cn("size-4 shrink-0", className)} aria-hidden />
            <span
              className={
                stage.state === "pending" || stage.state === "skipped"
                  ? "text-muted-foreground"
                  : undefined
              }
            >
              {stage.label}
              <span className="sr-only">: {stage.state}</span>
            </span>
            <span className="text-xs text-muted-foreground">
              {stage.state === "done" && stage.seconds !== undefined
                ? `${stage.seconds} s`
                : stage.state === "failed"
                  ? "stopped here"
                  : stage.state === "running" && stage.id === "runtime"
                    ? note
                    : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const isActive = (job: AssessmentJob | null) =>
  job?.status === "queued" || job?.status === "running";

export function RunTimeline({
  projectId,
  jobId,
  initialJob,
  initialEvents,
  labels,
  projectName,
  routes,
}: {
  projectId: string;
  jobId: string;
  initialJob: AssessmentJob | null;
  initialEvents: AssessmentJobEvent[];
  labels: CheckLabels;
  projectName: string;
  routes: string[];
}) {
  const router = useRouter();
  const [{ job, events }, setRun] = useState({
    job: initialJob,
    events: initialEvents,
  });
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<OutcomeFilter>("all");
  const active = isActive(job);
  const lastId = useRef(initialEvents.at(-1)?.id ?? 0);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let inFlight = false;

    async function poll(): Promise<void> {
      if (cancelled || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const response = await fetch(
          `/api/projects/${projectId}/assessment-jobs/${jobId}/events?after=${lastId.current}`,
        );
        if (!response.ok) throw new Error(String(response.status));
        const next = responseSchema.parse(await response.json());
        if (cancelled) return;
        lastId.current = next.events.at(-1)?.id ?? lastId.current;
        setFailed(false);
        setRun((current) => ({
          job: next.job,
          events: [...current.events, ...next.events],
        }));
        if (!isActive(next.job)) router.refresh();
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        inFlight = false;
      }
    }

    const interval = window.setInterval(() => void poll(), POLL_MS);
    const onVisibilityChange = (): void => void poll();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [active, jobId, projectId, router]);

  const view = buildRunView(events, { status: job?.status, labels, routes });
  const checks = view.pages.flatMap((page) => page.checks);
  const checking = view.pages.find((page) => page.state === "checking");

  return (
    <div className="surface-panel rounded-xl p-4 sm:p-5">
      <p className="text-sm font-semibold">
        {projectName}
        {view.startedAt ? (
          <>
            {" · "}
            <FormattedDateTime iso={view.startedAt} />
          </>
        ) : null}
      </p>
      <p className="mt-0.5 text-sm text-muted-foreground">
        <span role="status">
          {job ? job.status.replace(/^./, (c) => c.toUpperCase()) : "Finished"}
        </span>
        {job && view.attempt > 1
          ? ` · attempt ${view.attempt} of ${job.maxAttempts}`
          : ""}
        {view.pages.length > 0
          ? ` · ${view.seconds} s · ${view.pages.length} pages`
          : ""}
      </p>
      {job?.error ? (
        <p className="mt-1 text-sm text-destructive">{job.error}</p>
      ) : null}
      {failed ? (
        <p className="mt-1 text-sm text-destructive">
          Could not refresh. Retrying.
        </p>
      ) : null}
      {events.length === 0 && !active ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No step detail was recorded for this run.
        </p>
      ) : (
        <div className="mt-4">
          <Stages
            stages={view.stages}
            note={
              checking ? `page ${checking.index} of ${view.pages.length}` : ""
            }
          />
        </div>
      )}
      {view.pages.length > 0 ? (
        <div className="mt-5 border-t border-border/60 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1" role="group" aria-label="Show checks">
              {FILTERS.map(({ id, label }) => (
                <Button
                  key={id}
                  type="button"
                  size="sm"
                  variant={filter === id ? "secondary" : "ghost"}
                  aria-pressed={filter === id}
                  onClick={() => setFilter(id)}
                >
                  {label} ({id === "all" ? checks.length : countOf(checks, id)})
                </Button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              {countOf(checks, "passed")} with no issue ·{" "}
              {countOf(checks, "failed")} failed · {countOf(checks, "review")}{" "}
              to review
            </p>
          </div>
          <RunPages
            pages={view.pages}
            labels={labels}
            filter={filter}
            openIndex={active ? view.latestDone : null}
          />
        </div>
      ) : null}
    </div>
  );
}
