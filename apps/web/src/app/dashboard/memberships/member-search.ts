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

interface MemberSearchInput {
  organizationId: string;
  siteId: string;
  query: string;
  offset: number;
}

function narrowInput(input: unknown): MemberSearchInput | null {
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
    query.length > MAX_QUERY ||
    !Number.isSafeInteger(offset) ||
    (offset as number) < 0 ||
    (offset as number) > MAX_OFFSET
  ) {
    return null;
  }
  return { organizationId, siteId, query, offset: offset as number };
}

export async function searchMembers(input: unknown): Promise<MemberSearchOutcome> {
  const narrowed = narrowInput(input);
  if (!narrowed) {
    return { ok: false, message: "Check the member search and try again." };
  }
  const { organizationId, siteId, query, offset } = narrowed;

  const parameters = new URLSearchParams({
    limit: String(SEARCH_LIMIT),
    offset: String(offset),
    status: "active",
    siteId,
  });
  if (query) parameters.set("q", query);

  const result = await createCustomerApiRequester()({
    path: `/members?${parameters.toString()}`,
    organizationId,
    validateResponse: (value) => {
      const page = memberPageResponseValidator(organizationId, SEARCH_LIMIT, offset)(value);
      if (
        page.items.some(
          (member) =>
            member.siteId.toLowerCase() !== siteId || member.status !== "active",
        )
      ) {
        throw new Error("Invalid member search response scope");
      }
      return page;
    },
    authorizeOrganization: (organization) =>
      organization.sites.some((site) => site.id.toLowerCase() === siteId),
  });
  if (!result.ok) {
    return { ok: false, message: memberFailureMessage(result.failure) };
  }

  const siteName = result.organization.sites.find(
    (site) => site.id.toLowerCase() === siteId,
  )?.name;
  const labels = result.data.items.map(
    (member) => `${member.firstName} ${member.lastName}`,
  );
  const duplicateLabels = new Set(
    labels.filter((label, index) => labels.indexOf(label) !== index),
  );
  const items: MemberSearchOption[] = result.data.items.map((member, index) => {
    const label = labels[index] ?? `${member.firstName} ${member.lastName}`;
    const reference = duplicateLabels.has(label) ? `#${member.id.slice(0, 6)}` : null;
    return {
      value: member.id,
      label,
      detail: [siteName, reference].filter(Boolean).join(" · "),
    };
  });
  return { ok: true, items, hasMore: result.data.hasMore };
}
