export const COLLECTOR_SEARCH_LIMIT = 100;
export const COLLECTOR_SEARCH_MAX_QUERY = 100;

export interface CollectorSearchOption {
  value: string;
  label: string;
  detail: string;
}

export type CollectorSearchOutcome =
  | { ok: true; items: CollectorSearchOption[]; hasMore: boolean }
  | { ok: false; message: string };

function isCollectorSearchOption(value: unknown): value is CollectorSearchOption {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.value === "string" &&
    candidate.value.length > 0 &&
    typeof candidate.label === "string" &&
    typeof candidate.detail === "string"
  );
}

export function parseCollectorSearchOutcome(value: unknown): CollectorSearchOutcome | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.ok === true) {
    if (!Array.isArray(candidate.items) || typeof candidate.hasMore !== "boolean") return null;
    if (candidate.items.length > COLLECTOR_SEARCH_LIMIT) return null;
    if (!candidate.items.every(isCollectorSearchOption)) return null;
    return { ok: true, items: candidate.items, hasMore: candidate.hasMore };
  }
  if (candidate.ok === false && typeof candidate.message === "string" && candidate.message.length > 0) {
    return { ok: false, message: candidate.message };
  }
  return null;
}
