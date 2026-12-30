"use server";

import { cookies } from "next/headers";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import type { PlanOffer } from "../_lib/offers.ts";
import { validatePlanPage, validUuid } from "./contracts.ts";

export type MemberOffersResult = { ok: true; offers: Record<string, PlanOffer[]> } | { ok: false };

export async function loadMemberOffers(organizationId: unknown, memberId: unknown, revision: unknown): Promise<MemberOffersResult> {
  if (typeof organizationId !== "string" || !validUuid(organizationId) || typeof memberId !== "string" || !validUuid(memberId) ||
    ((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return { ok: false };
  const result = await createCustomerApiRequester().lookup({
    path: `/membership-plans?limit=100&offset=0&isActive=true&memberId=${memberId}`,
    organizationId,
    validateResponse: (value) => validatePlanPage(value, { limit: 100, offset: 0 }),
  });
  if (!result.ok || result.data.items.some((plan) => plan.organizationId.toLowerCase() !== organizationId.toLowerCase())) return { ok: false };
  return { ok: true, offers: Object.fromEntries(result.data.items.map((plan) => [plan.id.toLowerCase(), plan.offers ?? []])) };
}
