import "server-only";

import { isPublicError } from "@complyloop/analysis-core/contract/public-error";

import {
  type ActionState,
  unexpectedActionMessage,
} from "@/core/actions/action-state";
import type { AppHref } from "@/core/routes";

import { reportError } from "./observability";

function createErrorRef(): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 12);
}

export function publicErrorMessage(error: unknown): string {
  if (isPublicError(error)) return error.message;
  const errorRef = createErrorRef();
  reportError(error, { code: "server_action_error", errorRef });
  return unexpectedActionMessage(errorRef);
}

/** Throw `PublicError`, catch here. */
export async function runAction(
  run: () => Promise<string | void | { message: string; redirectTo?: AppHref }>,
): Promise<ActionState> {
  try {
    const result = await run();
    if (result && typeof result === "object") {
      return {
        ok: true,
        message: result.message,
        redirectTo: result.redirectTo,
      };
    }
    return {
      ok: true,
      message: typeof result === "string" ? result : "Done.",
    };
  } catch (error) {
    return { ok: false, message: publicErrorMessage(error) };
  }
}
