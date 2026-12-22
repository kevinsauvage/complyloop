#!/usr/bin/env tsx
/** `npm run db:ensure-owner -- <github-user-id> <github-login>` */
import { ensurePersonalOrgProvisioned } from "../src/server/workspace/personal-org";
import { loadLocalEnv } from "./db";

async function main(): Promise<void> {
  loadLocalEnv();
  const userId = process.argv[2]?.trim();
  const githubLogin = process.argv[3]?.trim();
  if (!userId || !githubLogin) {
    console.error(
      "Usage: npm run db:ensure-owner -- <github-user-id> <github-login>",
    );
    process.exit(1);
  }
  await ensurePersonalOrgProvisioned(userId, githubLogin);
  console.log(`Ensured personal org (owner) for ${githubLogin} (${userId}).`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
