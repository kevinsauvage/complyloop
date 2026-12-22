-- What a scheduled drain would have to do: active jobs (as `countActiveAssessmentJobs`) plus lapsed
-- temporary exceptions. Expiries are UTC ISO strings, hence the byte-order comparison.
SELECT (SELECT count(*) FROM pgboss.job WHERE name = 'assessment' AND state IN ('created', 'retry', 'active'))
     + (SELECT count(*) FROM requirements
        WHERE payload->'exception'->>'reason' = 'temporary'
          AND (payload->'exception'->>'expiresAt') COLLATE "C"
              <= replace(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS'), ' ', 'T') || 'Z')
