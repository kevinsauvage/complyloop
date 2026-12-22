-- The worker prunes events by age.
CREATE INDEX IF NOT EXISTS "assessment_job_events_at_idx"
  ON "assessment_job_events" ("at");
