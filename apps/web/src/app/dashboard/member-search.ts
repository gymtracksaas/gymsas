import "server-only";

import { createCustomerApiRequester, type ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import {
  canRemind,
  MEMBER_SEARCH_LIMIT,
  MEMBER_SEARCH_MAX_QUERY,
  parseMatchReason,
  type MemberMatchReason,
  type MemberSearchAnswer,
  type MemberSearchItem,
} from "./_lib/member-search-result";
import { canReadMembers } from "./_lib/page-access";
import { canRegisterWithoutCollect } from "./deadlines/contracts";
import { siteToday } from "./deadlines/receipt";
import { canCreateMembership } from "./memberships/contracts";
import {
  canCreateMember,
  canEditMemberSite,
  memberFailureMessage,
  memberPageResponseValidator,
  memberSiteName,
  validUuid,
  type Member,
  type MemberPage,
} from "./members/contracts";

type FoundPage = Pick<MemberPage, "hasMore"> & { found: { member: Member; matchReason: MemberMatchReason }[] };

function narrowInput(input: unknown): { organizationId: string; query: string; archived: boolean } | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const { organizationId, query, archived = false, ...rest } = input as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof organizationId !== "string" || !validUuid(organizationId) || typeof query !== "string" ||
      typeof archived !== "boolean") return null;
  const term = query.trim();
  return term && term.length <= MEMBER_SEARCH_MAX_QUERY ? { organizationId: organizationId.toLowerCase(), query: term, archived } : null;
}

function foundPageValidator(organizationId: string): ResponseValidator<FoundPage> {
  const validatePage = memberPageResponseValidator(organizationId, MEMBER_SEARCH_LIMIT, 0);
  return (value) => {
    const { items, hasMore } = validatePage(value);
    const rows = (value as { items: { matchReason?: unknown }[] }).items;
    return { hasMore, found: items.map((member, index) => ({ member, matchReason: parseMatchReason(rows[index]?.matchReason) })) };
  };
}

function searchItem(organization: MeContextOrganization, { member, matchReason }: FoundPage["found"][number]): MemberSearchItem {
  const { id, siteId, fullName, firstName, lastName, memberCode, memberNumber, phone, status, archivedAt, membershipSummary, insuranceSummary } = member;
  const timeZone = organization.sites.find((site) => site.id.toLowerCase() === siteId.toLowerCase())?.timezone;
  return {
    member: { id, siteId, fullName, firstName, lastName, memberCode, memberNumber, phone, status, archivedAt },
    siteName: memberSiteName(organization, siteId),
    matchReason,
    ...(membershipSummary === undefined ? {} : { membershipSummary }),
    ...(insuranceSummary === undefined ? {} : { insuranceSummary }),
    canMessage: !archivedAt && organization.status === "active" && timeZone !== undefined && canRemind(membershipSummary, siteToday(timeZone)),
    canEditPhone: canEditMemberSite(organization, siteId),
    canAddMembership: !archivedAt && status === "active" && canCreateMembership(organization),
  };
}

export async function searchWorkspaceMembers(input: unknown, signal?: AbortSignal): Promise<MemberSearchAnswer> {
  const narrowed = narrowInput(input);
  if (!narrowed) return { ok: false, message: "Vérifiez la recherche de membres, puis réessayez." };
  const { organizationId, query, archived } = narrowed;
  const parameters = new URLSearchParams({ limit: String(MEMBER_SEARCH_LIMIT), offset: "0", include: "search", q: query, ...(archived ? { archived: "true" } : {}) });
  const result = await createCustomerApiRequester()({
    path: `/members?${parameters}`,
    organizationId,
    ...(signal ? { signal } : {}),
    validateResponse: foundPageValidator(organizationId),
    authorizeOrganization: canReadMembers,
  });
  if (!result.ok) return { ok: false, message: memberFailureMessage(result.failure) };
  const { organization, data } = result;
  return {
    ok: true,
    items: data.found.map((found) => searchItem(organization, found)),
    hasMore: data.hasMore,
    newMemberForm: archived ? null : canRegisterWithoutCollect(organization) ? "register" : canCreateMember(organization) ? "new" : null,
  };
}
