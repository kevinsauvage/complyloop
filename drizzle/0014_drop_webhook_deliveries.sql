-- A duplicate delivery was handled in full anyway; job idempotency keys
-- (`<deliveryId>:<projectId>`) are what stop duplicate jobs.
DROP TABLE IF EXISTS "webhook_deliveries";
