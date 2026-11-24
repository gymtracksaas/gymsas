import { validUuid } from "../members/contracts";

export const MEMBER_SEARCH_LIMIT = 10;
export const MEMBER_SEARCH_MAX_QUERY = 100;
export const MEMBER_SEARCH_MAX_OFFSET = 100_000;

export interface MemberSearchInput {
  organizationId: string;
  siteId: string;
  query: string;
  offset: number;
}

export function narrowMemberSearchInput(input: unknown): MemberSearchInput | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const organizationId =
    typeof record.organizationId === "string" ? record.organizationId.toLowerCase() : "";
  const siteId = typeof record.siteId === "string" ? record.siteId.toLowerCase() : "";
  const query = typeof record.query === "string" ? record.query.trim() : "";
  const offset = record.offset;
  if (
    !validUuid(organizationId) ||
    !validUuid(siteId) ||
    query.length > MEMBER_SEARCH_MAX_QUERY ||
    !Number.isSafeInteger(offset) ||
    (offset as number) < 0 ||
    (offset as number) > MEMBER_SEARCH_MAX_OFFSET
  ) {
    return null;
  }
  return { organizationId, siteId, query, offset: offset as number };
}
