export interface MemberSearchOption {
  value: string;
  label: string;
  detail: string;
}

export type MemberSearchOutcome =
  | { ok: true; items: MemberSearchOption[]; hasMore: boolean }
  | { ok: false; message: string };
