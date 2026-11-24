import { validUuid } from "../members/contracts.ts";

import { MEMBER_SEARCH_MAX_QUERY } from "./member-search-contract.ts";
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
  const query = record.query;
  const offset = record.offset;
  if (
    !validUuid(organizationId) ||
    !validUuid(siteId) ||
    typeof query !== "string" ||
    query.trim().length > MEMBER_SEARCH_MAX_QUERY ||
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > MEMBER_SEARCH_MAX_OFFSET
  ) {
    return null;
  }
  return { organizationId, siteId, query: query.trim(), offset };
}
