/**
 * Stale-write protection is the caller's job: every writer holds `project-write:{projectId}`
 * and reads the rows it mutates inside that transaction.
 */

export function stampedNow<T extends object>(
  item: T,
): T & { updatedAt: string } {
  return { ...item, updatedAt: new Date().toISOString() };
}

export async function upsertPayloadRows<
  T extends { id: string; updatedAt?: string },
  Row,
>(
  items: readonly T[],
  toRow: (item: T) => Row,
  write: (rows: Row[]) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  await write(items.map(stampedNow).map(toRow));
}
