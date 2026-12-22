-- Until now every stored key was a Vercel AI Gateway key.
ALTER TABLE "org_ai_settings"
  ADD COLUMN "provider" text NOT NULL DEFAULT 'gateway'
  CONSTRAINT "org_ai_settings_provider_check"
  CHECK ("provider" IN ('gateway', 'openai', 'anthropic', 'google', 'mistral'));
ALTER TABLE "org_ai_settings" ALTER COLUMN "provider" DROP DEFAULT;

ALTER TABLE "org_ai_settings_events"
  ADD COLUMN "provider" text NOT NULL DEFAULT 'gateway'
  CONSTRAINT "org_ai_settings_events_provider_check"
  CHECK ("provider" IN ('gateway', 'openai', 'anthropic', 'google', 'mistral'));
ALTER TABLE "org_ai_settings_events" ALTER COLUMN "provider" DROP DEFAULT;
