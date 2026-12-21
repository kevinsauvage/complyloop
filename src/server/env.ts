/**
 * Lazy reads so `vi.stubEnv` works and nothing throws at import. `AUTH_*` stays with `src/auth.ts`
 * and the proxy, which run where this server-only module must not load.
 */
import "server-only";

function trimmed(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw ? raw : undefined;
}

function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function githubAppId(): string | undefined {
  return trimmed("GITHUB_APP_ID");
}

export function githubAppSlug(): string | undefined {
  return trimmed("GITHUB_APP_SLUG");
}

export function githubAppPrivateKey(): string | undefined {
  return trimmed("GITHUB_APP_PRIVATE_KEY");
}

export function githubApiBaseUrl(): string | undefined {
  return trimmed("GITHUB_API_BASE_URL");
}

export function githubWebhookSecret(): string | undefined {
  return trimmed("GITHUB_WEBHOOK_SECRET");
}

export function supportEmail(): string | null {
  return trimmed("COMPLYLOOP_SUPPORT_EMAIL") ?? null;
}

export function e2eAuthEnabled(): boolean {
  return process.env.E2E_AUTH_ENABLED === "1";
}

export function e2eProdHarnessAcknowledged(): boolean {
  return process.env.E2E_PROD_HARNESS === "1";
}

export function e2eFixtureRoot(): string | undefined {
  return trimmed("E2E_FIXTURE_ROOT");
}

export function assessmentCheckoutQuota(): {
  maxBytes: number;
  maxFiles: number;
  scanTimeoutMs: number;
} {
  return {
    maxBytes: positiveInt("ASSESSMENT_MAX_CHECKOUT_BYTES", 500 * 1024 * 1024),
    maxFiles: positiveInt("ASSESSMENT_MAX_CHECKOUT_FILES", 50_000),
    scanTimeoutMs: positiveInt("ASSESSMENT_MAX_CHECKOUT_SCAN_MS", 30_000),
  };
}

export function workerDispatchToken(): string | undefined {
  return trimmed("GH_WORKER_DISPATCH_TOKEN");
}

export function appRepoFullName(): string | undefined {
  return trimmed("APP_REPO_FULL_NAME");
}

export function vercelGitRepoOwner(): string | undefined {
  return trimmed("VERCEL_GIT_REPO_OWNER");
}

export function vercelGitRepoSlug(): string | undefined {
  return trimmed("VERCEL_GIT_REPO_SLUG");
}

export function aiGatewayApiKey(): string | undefined {
  return trimmed("AI_GATEWAY_API_KEY");
}

export function aiModel(): string | undefined {
  return trimmed("AI_MODEL");
}

export function aiKeysEncryptionKey(): string | undefined {
  return trimmed("AI_KEYS_ENCRYPTION_KEY");
}
