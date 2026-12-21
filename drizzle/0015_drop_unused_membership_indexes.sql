-- Every login lookup is org-scoped and uses `memberships_org_login_uidx`,
-- whose leading `org_id` column also serves org-only filters.
DROP INDEX IF EXISTS "memberships_github_login_idx";
DROP INDEX IF EXISTS "memberships_github_login_lower_idx";
DROP INDEX IF EXISTS "memberships_org_id_idx";
