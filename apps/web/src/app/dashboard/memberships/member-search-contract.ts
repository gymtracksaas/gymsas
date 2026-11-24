export const MEMBER_SEARCH_LIMIT = 10;
export const MEMBER_SEARCH_MAX_QUERY = 100;

export interface MemberSearchOption {
  value: string;
  label: string;
  detail: string;
}

export type MemberSearchOutcome =
  | { ok: true; items: MemberSearchOption[]; hasMore: boolean }
  | { ok: false; message: string };

function isMemberSearchOption(value: unknown): value is MemberSearchOption {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.value === "string" &&
    candidate.value.length > 0 &&
    typeof candidate.label === "string" &&
    typeof candidate.detail === "string"
  );
}

export function parseMemberSearchOutcome(value: unknown): MemberSearchOutcome | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.ok === true) {
    if (!Array.isArray(candidate.items) || typeof candidate.hasMore !== "boolean") return null;
    if (candidate.items.length > MEMBER_SEARCH_LIMIT) return null;
    if (!candidate.items.every(isMemberSearchOption)) return null;
    return { ok: true, items: candidate.items, hasMore: candidate.hasMore };
  }
  if (candidate.ok === false && typeof candidate.message === "string" && candidate.message.length > 0) {
    return { ok: false, message: candidate.message };
  }
  return null;
}
