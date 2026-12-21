/** Drizzle wraps query errors, so the pg code can sit several levels down the `cause` chain. */

const MAX_CAUSE_DEPTH = 8;

export function isUniqueViolation(error: unknown): boolean {
  return hasPgCode(error, "23505");
}

export function hasPgCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    if ("code" in current && current.code === code) return true;
    if (!("cause" in current)) return false;
    current = current.cause;
  }
  return false;
}
