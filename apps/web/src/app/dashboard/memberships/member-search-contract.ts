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
