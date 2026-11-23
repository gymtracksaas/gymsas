"use server";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import {
  memberFailureMessage,
  memberPageResponseValidator,
  validUuid,
} from "../members/contracts";
import type { MemberSearchOption, MemberSearchOutcome } from "./member-search-contract";

const SEARCH_LIMIT = 10;
const MAX_QUERY = 100;
const MAX_OFFSET = 100_000;

export async function searchMembers(input: {
  organizationId: string;
  siteId: string;
  query: string;
  offset: number;
}): Promise<MemberSearchOutcome> {
  if (!input || typeof input !== "object") {
    return { ok: false, message: "Check the member search and try again." };
  }
  const organizationId = typeof input.organizationId === "string" ? input.organizationId.toLowerCase() : "";
  const siteId = typeof input.siteId === "string" ? input.siteId.toLowerCase() : "";
  const query = typeof input.query === "string" ? input.query.trim() : "";
  const offset = input.offset;
  if (
    !validUuid(organizationId) ||
    (siteId && !validUuid(siteId)) ||
    query.length > MAX_QUERY ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > MAX_OFFSET
  ) {
    return { ok: false, message: "Check the member search and try again." };
  }

  const parameters = new URLSearchParams({
    limit: String(SEARCH_LIMIT),
    offset: String(offset),
    status: "active",
  });
  // The authorized member search is a prefix match on a first or last name.
  // Search the first word so a typed full name still finds its member, and let
  // the row's full identity plus site distinguish the choice.
  const searchTerm = query.split(/\s+/)[0] ?? "";
  if (searchTerm) parameters.set("q", searchTerm);
  if (siteId) parameters.set("siteId", siteId);

  const result = await createCustomerApiRequester()({
    path: `/members?${parameters.toString()}`,
    organizationId,
    validateResponse: memberPageResponseValidator(organizationId, SEARCH_LIMIT, offset),
    authorizeOrganization: (organization) =>
      !siteId || organization.sites.some((site) => site.id.toLowerCase() === siteId),
  });
  if (!result.ok) {
    return { ok: false, message: memberFailureMessage(result.failure) };
  }

  const siteNames = new Map(
    result.organization.sites.map((site) => [site.id.toLowerCase(), site.name]),
  );
  const items: MemberSearchOption[] = result.data.items
    .filter((member) => !siteId || member.siteId.toLowerCase() === siteId)
    .map((member) => ({
      value: member.id,
      label: `${member.firstName} ${member.lastName}`,
      detail: [
        siteNames.get(member.siteId.toLowerCase()),
        member.email ?? member.phone ?? "No contact details",
      ]
        .filter(Boolean)
        .join(" · "),
    }));
  return { ok: true, items, hasMore: result.data.hasMore };
}
