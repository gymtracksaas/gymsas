export type HistoryChange = { from: string | null; to: string | null };

type HistoryValue = string | number | boolean | null;

function historyText(value: HistoryValue | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

export function historyChanges<T extends Record<string, HistoryValue>>(
  before: T | null,
  after: T,
): Record<string, HistoryChange> {
  const changes: Record<string, HistoryChange> = {};
  for (const [field, value] of Object.entries(after)) {
    const from = historyText(before?.[field]);
    const to = historyText(value);
    if (from !== to) changes[field] = { from, to };
  }
  return changes;
}
