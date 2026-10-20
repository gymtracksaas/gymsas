"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createCustomerApiRequester, requestCustomerApi } from "@/lib/api/customer-api";
import { canChangeMembershipPlan, canCreateMembershipAtSite, canUpdateMembership, canUpdateMembershipAtSite, membershipFailureMessage, membershipForbiddenMessage, membershipMutationMatches, membershipUpdateBody, validateMembership, validMembershipDate, type Membership, type MembershipStatus } from "./contracts";

export interface MembershipFormState { message: string | null; outcomeUnknown?: boolean }
export type MembershipFormAction = (state: MembershipFormState, data: FormData) => Promise<MembershipFormState>;
const EMPTY: MembershipFormState = { message: null };
const value = (data: FormData, key: string): string => {
  const item = data.get(key);
  return typeof item === "string" ? item.trim() : "";
};
const statusValue = (value: string): value is MembershipStatus => ["active", "expired", "cancelled", "suspended"].includes(value);

function membershipFields(data: FormData) {
  const planId = value(data, "planId");
  const startDate = value(data, "startDate");
  const endDate = value(data, "endDate");
  const status = value(data, "status");
  if (!planId || !validMembershipDate(startDate) || !validMembershipDate(endDate) || endDate < startDate || !statusValue(status)) return null;
  return { planId, startDate, endDate, status };
}

export async function createMembershipAction(state: MembershipFormState, data: FormData): Promise<MembershipFormState> {
  if (state.outcomeUnknown) return state;
  const organizationId = value(data, "organizationId");
  const siteId = value(data, "siteId");
  const memberId = value(data, "memberId");
  const fields = membershipFields(data);
  if (!fields || !siteId || !memberId) return { message: "Choose a site, active member, and active plan, then check the dates." };
  const result = await requestCustomerApi<Membership>({
    path: "/memberships", organizationId, method: "POST",
    body: { siteId, memberId, ...fields }, validateResponse: validateMembership,
    authorizeOrganization: (organization) => canCreateMembershipAtSite(organization, siteId),
  });
  if (!result.ok) return { ...EMPTY, message: membershipFailureMessage(result.failure), ...(result.failure === "uncertain-mutation" ? { outcomeUnknown: true } : {}) };
  if (!membershipMutationMatches(result.data, { organizationId: result.organizationId, siteId, memberId, ...fields })) {
    return { message: membershipFailureMessage("uncertain-mutation"), outcomeUnknown: true };
  }
  revalidatePath("/dashboard/memberships");
  revalidatePath(`/dashboard/members/${result.data.memberId}`);
  redirect(`/dashboard/memberships/${encodeURIComponent(result.data.id)}?organization=${encodeURIComponent(result.organizationId)}`);
}

export async function updateMembershipAction(state: MembershipFormState, data: FormData): Promise<MembershipFormState> {
  if (state.outcomeUnknown) return state;
  const organizationId = value(data, "organizationId");
  const membershipId = value(data, "membershipId");
  const fields = membershipFields(data);
  if (!fields || !membershipId) return { message: "Check the membership details and try again." };

  const requestInAction = createCustomerApiRequester();
  const current = await requestInAction<Membership>({ path: `/memberships/${membershipId}`, organizationId, validateResponse: validateMembership });
  if (!current.ok) return { ...EMPTY, message: membershipFailureMessage(current.failure) };
  if (current.data.id.toLowerCase() !== membershipId.toLowerCase() || current.data.organizationId.toLowerCase() !== current.organizationId.toLowerCase()) {
    return { message: membershipFailureMessage("contract-error") };
  }
  if (!canUpdateMembershipAtSite(current.organization, current.data.siteId)) {
    // Either the role does not hold the grants this operation needs, or it is
    // not assigned to this site. A custom role is told which, because the
    // historical wording names the site and would be untrue for it. Legacy
    // Owner/Manager wording is unchanged.
    const message = current.organization.role === "custom" && !canUpdateMembership(current.organization)
      ? membershipForbiddenMessage(current.organization, "update")
      : "You cannot edit memberships at this site.";
    return { ...EMPTY, message };
  }

  // The body carries the plan only when the form changed it. A role that may
  // not change the plan gets no plan-named request: the API would refuse it
  // (a custom role cannot observe the coverage behind a plan correction),
  // and the refusal is reported with the truthful message instead.
  const body = membershipUpdateBody(current.data, fields);
  if (body.planId !== undefined && !canChangeMembershipPlan(current.organization)) {
    return { ...EMPTY, message: membershipForbiddenMessage(current.organization, "update") };
  }

  const result = await requestInAction<Membership>({
    path: `/memberships/${membershipId}`, organizationId: current.organizationId, method: "PATCH",
    body, validateResponse: validateMembership,
    authorizeOrganization: (organization) => canUpdateMembershipAtSite(organization, current.data.siteId),
  });
  if (!result.ok) return { ...EMPTY, message: membershipFailureMessage(result.failure, { organization: current.organization, capability: "update" }), ...(result.failure === "uncertain-mutation" ? { outcomeUnknown: true } : {}) };
  if (!membershipMutationMatches(result.data, {
    id: membershipId, organizationId: current.organizationId, siteId: current.data.siteId,
    memberId: current.data.memberId, planId: fields.planId, startDate: fields.startDate, endDate: fields.endDate, status: fields.status,
  })) return { message: membershipFailureMessage("uncertain-mutation"), outcomeUnknown: true };
  revalidatePath("/dashboard/memberships");
  revalidatePath(`/dashboard/memberships/${membershipId}`);
  revalidatePath(`/dashboard/members/${result.data.memberId}`);
  redirect(`/dashboard/memberships/${encodeURIComponent(membershipId)}?organization=${encodeURIComponent(result.organizationId)}`);
}
