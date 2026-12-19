-- AI-drafted reviews of manual requirements. A person accepts or rejects each
-- one; the status of a requirement is never derived from this table.
CREATE TABLE IF NOT EXISTS "requirement_ai_reviews" (
  "id" text PRIMARY KEY,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "requirement_id" text NOT NULL,
  "control_id" text NOT NULL,
  "status" text NOT NULL,
  "created_at" timestamptz NOT NULL,
  "payload" jsonb NOT NULL,
  CONSTRAINT "requirement_ai_reviews_status_check"
    CHECK ("status" IN ('queued', 'ready', 'failed', 'accepted', 'rejected', 'superseded'))
);

CREATE INDEX IF NOT EXISTS "requirement_ai_reviews_requirement_idx"
  ON "requirement_ai_reviews" ("project_id", "requirement_id", "created_at" DESC);

-- Reviews are drafted by the worker (Playwright cannot run in a Vercel action),
-- so the queue needs a fourth trigger kind.
ALTER TABLE "assessment_jobs"
  DROP CONSTRAINT IF EXISTS "assessment_jobs_trigger_check";

ALTER TABLE "assessment_jobs"
  ADD CONSTRAINT "assessment_jobs_trigger_check"
  CHECK ("trigger" IN ('manual', 'webhook', 'verify_remediation', 'review_requirement'));
