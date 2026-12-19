# Plan: live assessment page

Status: part 1, step 1 and step 2 built (no contrast ratios, snippets or per-probe events). Route: `/projects/<projectId>/assessments/<jobId>`.

## Decisions

Approved on 2026-12-17: the migration, the GitHub log link for the operator only, 7 days of detail.

## Part 1: Assessments tab (built, no migration)

- `/projects/<projectId>/assessments` is the only place to run, retry or cancel an assessment.
- It lists queued, running and failed jobs, then the last 30 completed runs (date, files, live pages, duration).
- The dashboard keeps a "View assessments" link and a line while a run is active.
- A run links to its own page only once step 1 below exists.

The sections below are the next parts.

## Data model

One insert-only table, used by both steps. It is a migration under `drizzle/`, so it needs approval.

```
assessment_job_events(
  id bigserial pk, job_id uuid not null, attempt int not null,
  project_id text not null references projects(id) on delete cascade,
  kind text not null,  -- stage | page | checks | contrast | site | done
  at timestamptz not null default now(), detail jsonb not null)
index (job_id, id)
```

Why not the job record, for step 2:

- `JOB_COLUMNS` selects the whole `data` (`packages/db/src/repo/assessment-jobs.ts`), so every poll, portfolio read and claim would carry the log.
- Each append rewrites a large jsonb value on the queue's busiest table.
- A retry keeps the same row, so a late write from attempt 1 could land in attempt 2.

Size per run of 25 pages: step 1 about 65 rows (10 KB); step 2 about 600 rows (125 KB typical, 500 KB worst). One row per stage, page, axe batch or probe, none per element. Elements capped at 10 per check and 50 per page, snippets at 160 characters.

Fallback without the migration: ship step 1 only, in `data.payload.progress`, excluded from `JOB_COLUMNS`.

## Step 1: stages and pages

- **Schema:** migration plus the table in `packages/db/src/schema.ts`.
- **Repo:** `packages/db/src/repo/assessment-job-events.ts` with `appendJobEvent` (each row carries its attempt; the page shows the newest, so a late write never shows) and `listJobEvents(projectId, jobId, afterId)`.
- **Worker:** `src/server/assessment/assessment-job-progress.ts`. Writes are ordered and best-effort, never throw, and are flushed (5 s cap) before `completeAssessmentJob`.
- **Stages:** `createStageTimer` (`assessment-scan.ts`) emits start and duration. Add no value to `ASSESSMENT_JOB_STAGES`: worker and app deploy separately, and an unknown stage would break the dashboard. Site-wide and link checks are a `site` event inside `runtime`.
- **Pages:** optional `onProgress` in `packages/analysis-core/src/runtime/scan.ts`; event types in `runtime/progress.ts`. Store the route path only, never the full URL (query strings can hold preview tokens).
- **API:** `GET /api/projects/[projectId]/assessment-jobs/[jobId]/events?after=<id>`, with `viewerCanViewProject`, the poll rate limit, and 404 when the job belongs to another project.
- **UI:** server page plus a client leaf polling every 3 s while active. Shows the newest attempt ("attempt n of m"). Link from each dashboard job row.

## Step 2: check by check

- **Axe passes:** `runAxeOnPage` also returns `passes` as `{id, count}`, so no element data crosses over.
- **Probes:** wrap `runProbe` so each reports when it finishes. These appear live; axe rows appear once per page.
- **Contrast:** the resolver returns measured ratio, required ratio and the reason for review (covered element, node budget, deadline, no selector).
- **Labels** are resolved at render time from ComplyLoop's catalog: code, title, theme and a "looks for" line.
- **Filters:** all / failed / to review. "View findings" link only after the job succeeds. Snippets go through `redactSecrets`.

## Retention and isolation

- Deleted with the project (foreign key cascade).
- Pruned after 7 days in `prunePipelineRetention`; the page then says "detail expired".
- Add the table to the size limits in `src/server/ops-thresholds.ts`.
- Nothing that derives statuses reads these events.

## Verification

- Identical `RuntimeScanResult` with and without `onProgress`.
- `npm run test:db`: earlier-attempt and post-completion writes dropped, cursor listing, project mismatch, cascade.
- Route: 404 for another project's job, 429 when rate-limited.
- Components: filter, newest attempt, expired detail.
- `npm run verify:gate`, then `npm run worker:drain` against a site with 2 or more pages.

## Risks

- Snippets can contain personal data from the audited site (capped and redacted, like finding pages).
- Per-page counts can differ from requirement statuses, which are merged later. Label them "what the engine saw on this page".
- Deploy the app and migration before the worker.
- Migration plus authorization: get an independent review before merge.

## Open questions

1. Approve the migration?
2. The GitHub Actions run belongs to the operator's repository and one run handles jobs from several organisations. Should the log link be operator-only, or dropped?
3. Is 7 days of detail enough?
4. Should the page also be reachable from the evidence of a finished run?

## Assumptions

- At most about 50 runs a day (about 45 MB of events a week, 175 MB worst case).
- Projects are hard-deleted, so the cascade applies. Not checked: how organisation deletion removes projects.
