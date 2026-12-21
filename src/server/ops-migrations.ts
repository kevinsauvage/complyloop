/** Unapplied migrations 500 on the first page that touches them; this check says what is wrong. */
export interface MigrationDrift {
  pending: string[];
  /** Database ahead of the code: not fatal, extra columns are harmless. */
  unknown: string[];
}

export function migrationDrift(
  localFiles: readonly string[],
  appliedIds: readonly string[],
): MigrationDrift {
  const applied = new Set(appliedIds);
  const local = new Set(localFiles);
  return {
    pending: localFiles.filter((file) => !applied.has(file)),
    unknown: appliedIds.filter((id) => !local.has(id)),
  };
}
