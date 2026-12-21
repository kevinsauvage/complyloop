export function effectiveBranch(
  github:
    | { defaultBranch?: string | undefined; trackedBranch?: string | undefined }
    | undefined,
): string | undefined {
  return github?.trackedBranch || github?.defaultBranch || undefined;
}

/** Git-free so request handlers don't bundle isomorphic-git. */
export function refForProjectCheckout(
  project: { github?: { trackedBranch?: string | undefined } | undefined },
  ref?: string,
): string | undefined {
  return ref ?? project.github?.trackedBranch;
}
