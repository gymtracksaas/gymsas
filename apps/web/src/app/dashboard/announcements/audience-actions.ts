"use server";

import { cookies } from "next/headers";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { staffPageResponseValidator, validUuid } from "../staff/contracts";
import {
  audienceNames, maximumTargets, peoplePageSize, readersPage, readersPageSize, recipientCount, type Audience, type AudienceTarget,
} from "./contracts";

async function allowed(organizationId: string, revision: string | null) {
  return typeof organizationId === "string" && validUuid(organizationId)
    && ((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) === revision;
}

export async function countRecipients(organizationId: string, revision: string | null, audience: Audience) {
  if (!audience || typeof audience !== "object" || !Object.hasOwn(audienceNames, audience.kind)) return null;
  const query = new URLSearchParams({ kind: audience.kind });
  if (audience.kind !== "everyone") {
    if (!Array.isArray(audience.ids) || !audience.ids.length || audience.ids.length > maximumTargets
      || !audience.ids.every(id => typeof id === "string" && validUuid(id))) return null;
    query.set("ids", audience.ids.join(","));
  }
  if (!await allowed(organizationId, revision)) return null;
  const result = await createCustomerApiRequester().lookup({
    path: `/announcements/recipients?${query}`, organizationId, validateResponse: recipientCount,
  });
  return result.ok ? result.data : null;
}

export async function searchPeople(
  organizationId: string, revision: string | null, search: string, offset: number,
): Promise<{ items: AudienceTarget[]; hasMore: boolean } | null> {
  if (typeof search !== "string" || search.length > 100 || !Number.isInteger(offset) || offset < 0 || offset > 100000) return null;
  if (!await allowed(organizationId, revision)) return null;
  const query = new URLSearchParams({
    limit: String(peoplePageSize), offset: String(offset), excludeOwner: "true", activeOnly: "true",
  });
  if (search.trim()) query.set("q", search.trim());
  const result = await createCustomerApiRequester().lookup({
    path: `/staff?${query}`, organizationId, validateResponse: staffPageResponseValidator(organizationId, peoplePageSize, offset),
  });
  if (!result.ok) return null;
  return {
    items: result.data.items.map(({ id, displayName, contactEmail }) => ({ id, name: displayName, email: contactEmail })),
    hasMore: result.data.hasMore,
  };
}

export async function loadReaders(organizationId: string, revision: string | null, announcementId: string, offset: number) {
  if (typeof announcementId !== "string" || !validUuid(announcementId)
    || !Number.isInteger(offset) || offset < 0 || offset > 100000) return null;
  if (!await allowed(organizationId, revision)) return null;
  const result = await createCustomerApiRequester().lookup({
    path: `/announcements/${announcementId}/readers?limit=${readersPageSize}&offset=${offset}`, organizationId,
    validateResponse: value => readersPage(value, offset),
  });
  return result.ok ? result.data : null;
}
