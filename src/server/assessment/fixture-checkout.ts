import "server-only";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { assertE2EFixtureRoot } from "../e2e-harness";

/** Apart from `repo-checkout` so single-file handlers don't bundle pure-JS git. */
export async function withFixtureCheckout<T>(
  fn: (rootPath: string) => Promise<T>,
): Promise<T> {
  const fixtureRoot = assertE2EFixtureRoot();
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "complyloop-e2e-"));
  try {
    fs.cpSync(fixtureRoot, rootPath, { recursive: true });
    return await fn(rootPath);
  } finally {
    fs.rmSync(rootPath, { recursive: true, force: true });
  }
}
