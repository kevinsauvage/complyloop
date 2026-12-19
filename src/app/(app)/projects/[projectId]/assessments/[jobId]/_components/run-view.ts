import type { AssessmentJobEvent } from "@/core/assessment/assessment-job-events";
import type { AssessmentJob } from "@/core/assessment/assessment-jobs";

export type PageCheck = NonNullable<
  Extract<AssessmentJobEvent, { kind: "page" }>["detail"]["checks"]
>[number];

/** Catalog text for a check, in theme order; out-of-scope checks have none. */
export type CheckLabels = Record<
  string,
  { code: string; title: string; description: string; theme: string }
>;

const STAGES = [
  { id: "checkout", label: "Get the code" },
  { id: "changedetection", label: "Find what changed" },
  { id: "ast", label: "Analyse the code" },
  { id: "runtime", label: "Audit the live site" },
  { id: "site", label: "Compare pages with each other" },
  { id: "apply", label: "Update requirements and evidence" },
];

export interface StageView {
  id: string;
  label: string;
  state: "done" | "running" | "failed" | "pending" | "skipped";
  seconds?: number;
}

export interface PageView {
  index: number;
  route: string;
  state: "waiting" | "checking" | "done" | "failed" | "unfinished";
  checks: PageCheck[];
  skippedProbes: number;
}

const secondsBetween = (from: string, to: string) =>
  Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));

/** The newest attempt only; a stage lasts until the next one starts. */
export function buildRunView(
  events: readonly AssessmentJobEvent[],
  {
    status,
    labels,
    routes,
  }: {
    /** Undefined once the queue has deleted the job. */
    status: AssessmentJob["status"] | undefined;
    labels: CheckLabels;
    routes: readonly string[];
  },
) {
  const running = status === "running";
  // A queued job may still be retried, so nothing is ruled out yet.
  const active = running || status === "queued";
  const attempt = events.reduce((max, e) => Math.max(max, e.attempt), 0);
  const current = events.filter((e) => e.attempt === attempt);
  const started = new Map<string, string>();
  const ended = new Map<string, string>();
  const pages = new Map<number, PageView>();
  let open: string | undefined;
  let total = active ? routes.length : 0;
  const enter = (stage: string | undefined, at: string) => {
    if (open) ended.set(open, at);
    open = stage;
    if (stage) started.set(stage, at);
  };

  for (const event of current) {
    switch (event.kind) {
      case "stage":
        enter(event.detail.stage, event.at);
        break;
      case "site":
        enter("site", event.at);
        break;
      case "done":
        enter(undefined, event.at);
        break;
      case "page": {
        const { route, index, state, checks, skippedProbes } = event.detail;
        total = event.detail.total;
        pages.set(index, {
          index,
          route,
          state:
            state === "started" ? (active ? "checking" : "unfinished") : state,
          checks: (checks ?? []).filter((check) => labels[check.checkId]),
          skippedProbes: skippedProbes ?? 0,
        });
        break;
      }
      default: {
        const unknown: never = event;
        return unknown;
      }
    }
  }

  const stages: StageView[] = STAGES.map(({ id, label }) => {
    const from = started.get(id);
    const to = ended.get(id);
    if (!from) {
      return { id, label, state: active ? "pending" : "skipped" };
    }
    // The stage is emitted even without a live URL: no page means no audit.
    if (id === "runtime" && pages.size === 0 && to) {
      return { id, label, state: "skipped" };
    }
    if (to) {
      return { id, label, state: "done", seconds: secondsBetween(from, to) };
    }
    if (running) return { id, label, state: "running" };
    return { id, label, state: status === "succeeded" ? "done" : "failed" };
  });

  const allPages = Array.from(
    { length: Math.max(total, pages.size) },
    (_, position): PageView =>
      pages.get(position + 1) ?? {
        index: position + 1,
        route: routes[position] ?? "",
        state: active ? "waiting" : "unfinished",
        checks: [],
        skippedProbes: 0,
      },
  );

  const first = current[0];
  const last = current.at(-1);
  return {
    attempt,
    stages,
    pages: current.length > 0 ? allPages : [],
    startedAt: first?.at,
    seconds: first && last ? secondsBetween(first.at, last.at) : 0,
    latestDone: Math.max(
      0,
      ...[...pages.values()]
        .filter((page) => page.state === "done")
        .map((page) => page.index),
    ),
  };
}
