-- Live log of an assessment run, shown on its page and pruned after 7 days.
-- `job_id` has no foreign key: pg-boss deletes its own jobs.
CREATE TABLE IF NOT EXISTS "assessment_job_events" (
  "id" bigserial PRIMARY KEY,
  "job_id" uuid NOT NULL,
  "attempt" integer NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "at" timestamptz NOT NULL DEFAULT now(),
  "detail" jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS "assessment_job_events_job_idx"
  ON "assessment_job_events" ("job_id", "id");

CREATE INDEX IF NOT EXISTS "assessment_job_events_project_kind_idx"
  ON "assessment_job_events" ("project_id", "kind");
