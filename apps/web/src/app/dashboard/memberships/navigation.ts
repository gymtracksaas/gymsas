import { validUuid } from "./contracts.ts";
import { EFFECTIVE_MEMBERSHIP_STATUSES } from "./validity.ts";

export type SearchValue = string | string[] | undefined;
export type SearchValues = Record<string, SearchValue>;
export const MEMBERSHIP_PAGE_SIZE = 25;
export const MAX_OFFSET = 100000;

export function searchText(value: SearchValue, maxLength = 100): string {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.trim().length > maxLength) throw new Error("Invalid search");
  return value.trim();
}

export function searchId(value: SearchValue): string {
  const id = searchText(value);
  if (id && !validUuid(id)) throw new Error("Invalid selection");
  return id.toLowerCase();
}

export function pageOffset(value: SearchValue): number {
  if (value === undefined) return 0;
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new Error("Invalid page");
  const offset = Number(value);
  if (!Number.isSafeInteger(offset) || offset > MAX_OFFSET) throw new Error("Invalid page");
  return offset;
}

export function membershipFilters(params: SearchValues) {
  const status = searchText(params.status);
  if (status && !EFFECTIVE_MEMBERSHIP_STATUSES.some((candidate) => candidate === status)) throw new Error("Invalid status");
  return {
    siteId: searchId(params.siteId), memberId: searchId(params.memberId), status,
    offset: pageOffset(params.offset), memberQ: searchText(params.memberQ), memberOffset: pageOffset(params.memberOffset),
  };
}

export function workspaceHref(path: string, organizationId: string, values: Record<string, string | number> = {}): string {
  const query = new URLSearchParams({ organization: organizationId });
  for (const [key, value] of Object.entries(values)) {
    if (value !== "") query.set(key, String(value));
  }
  return `${path}?${query}`;
}

export function memberChoiceLabel(
  member: { firstName: string; lastName: string; phone: string | null; siteId: string },
  sites: readonly { id: string; name: string }[],
): string {
  const site = sites.find((entry) => entry.id.toLowerCase() === member.siteId.toLowerCase());
  return [`${member.firstName} ${member.lastName}`, site?.name, member.phone].filter(Boolean).join(" · ");
}
