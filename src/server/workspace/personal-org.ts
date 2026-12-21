import "server-only";

import { getDrizzle } from "@complyloop/db/postgres";
import { provisionPersonalOrg } from "@complyloop/db/repo/orgs";

export async function ensurePersonalOrgProvisioned(
  userId: string,
  githubLogin: string,
): Promise<void> {
  await provisionPersonalOrg(await getDrizzle(), userId, githubLogin);
}
