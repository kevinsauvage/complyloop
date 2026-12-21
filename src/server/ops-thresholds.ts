export const PIPELINE_TABLES = [
  "assessments",
  "assessment_job_events",
] as const;

export type PipelineTable = (typeof PIPELINE_TABLES)[number];

export interface OpsSignals {
  queuedJobs: number;
  /** A single stale job is the only signal when the dispatch token is missing or the drain stopped. */
  oldestQueuedJobAgeMs: number | null;
  evidenceBytes: number;
  evidenceRowsEstimate: number;
  pipelineTableBytes?: Partial<Record<PipelineTable, number>>;
}

export interface OpsThresholds {
  maxQueuedJobs: number;
  maxQueuedJobAgeMs: number;
  maxEvidenceBytes: number;
  maxPipelineTableBytes: number;
}

export interface OpsEvaluation {
  ok: boolean;
  failures: string[];
}

export const DEFAULT_OPS_THRESHOLDS: OpsThresholds = {
  maxQueuedJobs: 50,
  // Past the 15-minute backstop, so a normal dispatch delay never trips it.
  maxQueuedJobAgeMs: 20 * 60 * 1000,
  maxEvidenceBytes: 1024 * 1024 * 1024,
  // 512 MiB means retention stopped running, not that the app is busy.
  maxPipelineTableBytes: 512 * 1024 * 1024,
};

export function evidenceBytesFromMb(mb: number): number {
  return mb * 1024 * 1024;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024)
    return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${bytes} B`;
}

function formatDuration(ms: number): string {
  const minutes = ms / 60_000;
  return minutes >= 60
    ? `${(minutes / 60).toFixed(1)} h`
    : `${Math.round(minutes)} min`;
}

/** Fail closed: every breached threshold fails, and odd input fails explicitly. */
export function evaluateOpsStatus(
  signals: OpsSignals,
  thresholds: OpsThresholds = DEFAULT_OPS_THRESHOLDS,
): OpsEvaluation {
  const failures: string[] = [];

  if (!Number.isSafeInteger(signals.queuedJobs) || signals.queuedJobs < 0) {
    failures.push(`queuedJobs is not a usable count: ${signals.queuedJobs}.`);
  } else if (signals.queuedJobs > thresholds.maxQueuedJobs) {
    failures.push(
      `queuedJobs ${signals.queuedJobs} exceeds max ${thresholds.maxQueuedJobs} — ` +
        "the dispatch/schedule drain stopped keeping up.",
    );
  }

  const { oldestQueuedJobAgeMs } = signals;
  if (oldestQueuedJobAgeMs !== null) {
    if (!Number.isFinite(oldestQueuedJobAgeMs) || oldestQueuedJobAgeMs < 0) {
      failures.push(
        `oldestQueuedJobAgeMs is not a usable duration: ${oldestQueuedJobAgeMs}.`,
      );
    } else if (oldestQueuedJobAgeMs > thresholds.maxQueuedJobAgeMs) {
      failures.push(
        `oldest queued assessment job is ${formatDuration(oldestQueuedJobAgeMs)} old ` +
          `(max ${formatDuration(thresholds.maxQueuedJobAgeMs)}) — the drain stalled; ` +
          "jobs are not being picked up (check GH_WORKER_DISPATCH_TOKEN and the worker schedule).",
      );
    }
  }

  if (
    !Number.isSafeInteger(signals.evidenceBytes) ||
    signals.evidenceBytes < 0
  ) {
    failures.push(
      `evidenceBytes is not a usable count: ${signals.evidenceBytes}.`,
    );
  } else if (signals.evidenceBytes > thresholds.maxEvidenceBytes) {
    failures.push(
      `evidence size ${formatBytes(signals.evidenceBytes)} ` +
        `(${signals.evidenceRowsEstimate} rows est.) exceeds max ` +
        `${formatBytes(thresholds.maxEvidenceBytes)} — ` +
        "review retention (docs/vercel.md §5) before the table degrades the database.",
    );
  }

  for (const table of PIPELINE_TABLES) {
    const bytes = signals.pipelineTableBytes?.[table];
    if (bytes === undefined) continue;
    if (!Number.isSafeInteger(bytes) || bytes < 0) {
      failures.push(`${table} size is not a usable count: ${bytes}.`);
    } else if (bytes > thresholds.maxPipelineTableBytes) {
      failures.push(
        `${table} size ${formatBytes(bytes)} exceeds max ` +
          `${formatBytes(thresholds.maxPipelineTableBytes)} — ` +
          "pipeline retention (repo/retention.ts) is not keeping the table bounded.",
      );
    }
  }

  return { ok: failures.length === 0, failures };
}
