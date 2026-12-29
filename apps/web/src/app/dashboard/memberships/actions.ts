"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { MembershipChanged } from "../_lib/membership-creation";
import { recordMembership, updateMembership } from "./mutations";
import { membershipCreationFields, membershipFormFields, validUuid } from "./contracts";

export interface MembershipFormState {
  savedHref?: string;
  refreshOnClose?: boolean;
  message: string | null;
  outcomeUnknown?: boolean;
  membershipChanged?: MembershipChanged;
  code?: string;
}
export type MembershipFormAction = (state: MembershipFormState, data: FormData) => Promise<MembershipFormState>;
const EMPTY: MembershipFormState = { message: null };
const value = (data: FormData, key: string): string => {
  const item = data.get(key);
  return typeof item === "string" ? item.trim() : "";
};

export async function createMembershipAction(state: MembershipFormState, data: FormData): Promise<MembershipFormState> {
  const organizationId = value(data, "organizationId");
  const siteId = value(data, "siteId");
  const idempotencyKey = value(data, "idempotencyKey");
  const fields = membershipCreationFields(data);
  if (!fields || !validUuid(organizationId) || !validUuid(siteId) || !validUuid(idempotencyKey)) {
    return { message: "Choisissez un site, un membre actif, une formule active et des dates valides, puis réessayez." };
  }
  const outcome = await recordMembership(createCustomerApiRequester(), { organizationId, siteId, idempotencyKey, fields });
  if (!outcome.ok) {
    return {
      message: outcome.message,
      ...(outcome.code ? { code: outcome.code } : {}),
      ...(outcome.outcomeUnknown ? { outcomeUnknown: true } : {}),
    };
  }
  if (outcome.kind === "changed") return { message: null, membershipChanged: outcome.membershipChanged };
  const savedHref = `/dashboard/memberships/${encodeURIComponent(outcome.id)}?organization=${encodeURIComponent(outcome.organizationId)}`;
  const inDialog = data.get("inDialog") === "true";
  if (inDialog && (await headers()).get("next-url")?.toLowerCase() === `/dashboard/members/${outcome.memberId.toLowerCase()}`) {
    return { message: null, savedHref, refreshOnClose: true };
  }
  revalidatePath("/dashboard/memberships");
  revalidatePath("/dashboard/deadlines");
  revalidatePath(`/dashboard/members/${outcome.memberId}`);
  if (inDialog) return { message: null, savedHref };
  redirect(savedHref);
}

export async function updateMembershipAction(state: MembershipFormState, data: FormData): Promise<MembershipFormState> {
  if (state.outcomeUnknown) return state;
  const organizationId = value(data, "organizationId");
  const membershipId = value(data, "membershipId");
  const fields = membershipFormFields(data);
  if (!fields || !membershipId) return { message: "Vérifiez les informations de l’abonnement, puis réessayez." };

  const outcome = await updateMembership(createCustomerApiRequester(), { organizationId, membershipId, fields });
  if (!outcome.ok) return { ...EMPTY, message: outcome.message, ...(outcome.outcomeUnknown ? { outcomeUnknown: true } : {}) };
  const savedHref = `/dashboard/memberships/${encodeURIComponent(membershipId)}?organization=${encodeURIComponent(outcome.organizationId)}`;
  if (data.get("inDialog") === "true") return { message: null, savedHref, refreshOnClose: true };
  revalidatePath("/dashboard/memberships");
  revalidatePath(`/dashboard/memberships/${membershipId}`);
  revalidatePath(`/dashboard/members/${outcome.membership.memberId}`);
  redirect(savedHref);
}
