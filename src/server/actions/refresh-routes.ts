/**
 * Triage writes revalidate only these. One `revalidatePath(pattern, "page")` covers every project.
 * Kept out of `./shared` so tests mocking it need not provide this.
 */
export const COMPLIANCE_LOOP_ROUTES = [
  // The cross-project dashboard aggregates the same rows.
  "/projects",
  "/projects/[projectId]/dashboard",
  "/projects/[projectId]/assessments",
  "/projects/[projectId]/findings",
  "/projects/[projectId]/requirements",
  "/projects/[projectId]/evidence",
] as const;
