import "server-only";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { memberFailureMessage } from "../members/contracts";
import { canCreateMembershipAtSite } from "./contracts";
import { narrowMemberSearchInput } from "./member-search-input";
import { memberSearchPageValidator } from "./member-search-validation";
import { MEMBER_SEARCH_LIMIT, type MemberSearchOption, type MemberSearchOutcome } from "./member-search-contract";

export async function searchMembers(
  input: unknown,
  signal?: AbortSignal | { signal?: AbortSignal },
): Promise<MemberSearchOutcome> {
  const callerSignal =
    signal instanceof AbortSignal ? signal : signal?.signal;
  const narrowed = narrowMemberSearchInput(input);
  if (!narrowed) {
    return { ok: false, message: "Check the member search and try again." };
  }
  const { organizationId, siteId, query, offset } = narrowed;

  const parameters = new URLSearchParams({
    limit: String(MEMBER_SEARCH_LIMIT),
    offset: String(offset),
    status: "active",
    siteId,
  });
  if (query) parameters.set("q", query);

  const result = await createCustomerApiRequester()({
    path: `/members?${parameters.toString()}`,
    organizationId,
    ...(callerSignal ? { signal: callerSignal } : {}),
    validateResponse: memberSearchPageValidator(
      organizationId,
      siteId,
      MEMBER_SEARCH_LIMIT,
      offset,
    ),
    authorizeOrganization: (organization) =>
      canCreateMembershipAtSite(organization, siteId),
  });
  if (!result.ok) {
    return { ok: false, message: memberFailureMessage(result.failure) };
  }

  const siteName = result.organization.sites.find(
    (site) => site.id.toLowerCase() === siteId,
  )?.name;
  const items: MemberSearchOption[] = result.data.items.map((member) => ({
    value: member.id,
    label: `${member.firstName} ${member.lastName}`,
    detail: [siteName, `#${member.id.slice(0, 8)}`].filter(Boolean).join(" · "),
  }));
  return { ok: true, items, hasMore: result.data.hasMore };
}
