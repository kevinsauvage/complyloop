-- `assessments_project_completed_at_idx` and `findings_project_status_severity_idx`
-- start with the same columns, so they serve the same lookups.
DROP INDEX IF EXISTS "assessments_project_id_idx";
DROP INDEX IF EXISTS "findings_project_status_idx";
