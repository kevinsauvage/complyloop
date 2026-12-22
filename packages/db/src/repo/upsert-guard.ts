/**
 * Stale-write protection is the caller's job: every writer holds `project-write:{projectId}`
 * and reads the rows it mutates inside that transaction.
 */

export function stampedNow<T extends object>(
  item: T,
): T & { updatedAt: string } {
  return { ...item, updatedAt: new Date().toISOString() };
}

/** One statement holds at most 65,534 parameters. The caller's transaction keeps the chunks atomic. */
const ROWS_PER_STATEMENT = 1_000;

export async function inChunks<Row>(
  rows: readonly Row[],
  write: (rows: Row[]) => Promise<void>,
): Promise<void> {
  for (let start = 0; start < rows.length; start += ROWS_PER_STATEMENT) {
    await write(rows.slice(start, start + ROWS_PER_STATEMENT));
  }
}

export async function upsertPayloadRows<
  T extends { id: string; updatedAt?: string },
  Row,
>(
  items: readonly T[],
  toRow: (item: T) => Row,
  write: (rows: Row[]) => Promise<void>,
): Promise<void> {
  await inChunks(items.map(stampedNow).map(toRow), write);
}
