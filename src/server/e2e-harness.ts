import "server-only";

import fs from "node:fs";
import path from "node:path";

import {
  e2eAuthEnabled,
  e2eFixtureRoot,
  e2eProdHarnessAcknowledged,
} from "./env";

/**
 * In production the harness requires `E2E_PROD_HARNESS=1` (set only by Playwright): otherwise throw
 * rather than swap real checkouts for a fixture and skip App enforcement.
 */
export function isE2EHarnessEnabled(): boolean {
  if (!e2eAuthEnabled()) return false;
  if (process.env.NODE_ENV === "production" && !e2eProdHarnessAcknowledged()) {
    throw new Error(
      "E2E_AUTH_ENABLED=1 is set in production without E2E_PROD_HARNESS=1. " +
        "Unset E2E_AUTH_ENABLED — the harness swaps real GitHub checkouts for a " +
        "local fixture tree, skips production GitHub App enforcement, and runs " +
        "assessment jobs in-request. (Playwright sets E2E_PROD_HARNESS=1 on its " +
        "own server; see playwright.config.ts. Never set it on a real deployment.)",
    );
  }
  return true;
}

export function assertE2EFixtureRoot(): string {
  if (!isE2EHarnessEnabled()) {
    throw new Error("E2E harness is not enabled.");
  }
  const raw = e2eFixtureRoot();
  if (!raw) {
    throw new Error(
      "E2E_AUTH_ENABLED=1 requires E2E_FIXTURE_ROOT (absolute path to fixture source).",
    );
  }
  const root = path.resolve(raw);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`E2E_FIXTURE_ROOT is not a directory: ${root}`);
  }
  return root;
}
