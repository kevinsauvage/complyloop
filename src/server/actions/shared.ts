import { revalidatePath } from "next/cache";

import { PublicError } from "@complyloop/analysis-core/contract/public-error";

import { getSession } from "@/server/auth-session";

export interface SignedInUser {
  userId: string;
  githubLogin: string | null;
}

export async function requireSignedIn(
  message = "Sign in to continue.",
): Promise<SignedInUser> {
  const session = await getSession();
  const userId = session?.user?.id;
  if (!userId) throw new PublicError(message);
  return { userId, githubLogin: session?.user?.login ?? null };
}

/** `revalidatePath` needs the `type` argument for a dynamic segment; that invalidates every project's page. */
export function refresh(...paths: string[]): void {
  if (paths.length === 0) {
    revalidatePath("/", "layout");
    return;
  }
  for (const path of new Set(paths)) {
    if (path.includes("[")) revalidatePath(path, "page");
    else revalidatePath(path);
  }
}
