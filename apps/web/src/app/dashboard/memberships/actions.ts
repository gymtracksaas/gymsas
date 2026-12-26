"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { createMembership, updateMembership } from "./mutations";
import { membershipFormFields } from "./contracts";

export interface MembershipFormState { savedHref?: string; message: string | null; outcomeUnknown?: boolean }
export type MembershipFormAction = (state: MembershipFormState, data: FormData) => Promise<MembershipFormState>;
const EMPTY: MembershipFormState = { message: null };
const value = (data: FormData, key: string): string => {
  const item = data.get(key);
  return typeof item === "string" ? item.trim() : "";
};

export async function createMembershipAction(state: MembershipFormState, data: FormData): Promise<MembershipFormState> {
  if (state.outcomeUnknown) return state;
  const organizationId = value(data, "organizationId");
  const siteId = value(data, "siteId");
  const memberId = value(data, "memberId");
  const fields = membershipFormFields(data);
  if (!fields || !siteId || !memberId) return { message: "Choisissez un site, un membre actif et une formule active, puis vérifiez les dates." };
  const outcome = await createMembership(createCustomerApiRequester(), { organizationId, siteId, memberId, fields });
  if (!outcome.ok) return { ...EMPTY, message: outcome.message, ...(outcome.outcomeUnknown ? { outcomeUnknown: true } : {}) };
  revalidatePath("/dashboard/memberships");
  revalidatePath(`/dashboard/members/${outcome.membership.memberId}`);
  const savedHref = `/dashboard/memberships/${encodeURIComponent(outcome.membership.id)}?organization=${encodeURIComponent(outcome.organizationId)}`;
  if (data.get("inDialog") === "true") return { message: null, savedHref };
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
  revalidatePath("/dashboard/memberships");
  revalidatePath(`/dashboard/memberships/${membershipId}`);
  revalidatePath(`/dashboard/members/${outcome.membership.memberId}`);
  const savedHref = `/dashboard/memberships/${encodeURIComponent(membershipId)}?organization=${encodeURIComponent(outcome.organizationId)}`;
  if (data.get("inDialog") === "true") return { message: null, savedHref };
  redirect(savedHref);
}
