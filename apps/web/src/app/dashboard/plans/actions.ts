"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { parsePlanForm, validateMembershipPlan, type MembershipPlan } from "./contracts";

export interface PlanFormState { message: string | null }
export type PlanFormAction = (state: PlanFormState, data: FormData) => Promise<PlanFormState>;

const failureMessage = (failure: string): string => {
  switch (failure) {
    case "unauthenticated": return "Your session has ended. Sign in again.";
    case "forbidden": return "Only an Owner can manage plans in this organization.";
    case "validation": return "Check the plan details and try again.";
    case "not-found": return "This plan is unavailable in the selected organization.";
    case "organization-inactive": return "This organization is read-only while it is inactive.";
    case "conflict": return "This change conflicts with the current plan records.";
    case "uncertain-mutation": return "We could not confirm whether the plan was saved. Reload the plans before trying again.";
    case "contract-error": return "The service returned an unexpected plan response.";
    default: return "Plans are temporarily unavailable. Try again shortly.";
  }
};

function value(data: FormData, key: string): string {
  const item = data.get(key);
  return typeof item === "string" ? item.trim() : "";
}

export async function createPlanAction(_state: PlanFormState, data: FormData): Promise<PlanFormState> {
  const organizationId = value(data, "organizationId");
  const form = parsePlanForm(data);
  if (!form.ok) return { message: form.priceError ?? "Enter a valid name, duration, price, currency, and status." };

  const result = await requestCustomerApi<MembershipPlan>({
    path: "/membership-plans",
    organizationId,
    method: "POST",
    body: form.payload,
    validateResponse: validateMembershipPlan,
    authorizeOrganization: (organization) => organization.role === "owner",
  });
  if (!result.ok) return { message: failureMessage(result.failure) };
  if (result.data.organizationId.toLowerCase() !== result.organizationId) {
    return { message: failureMessage("uncertain-mutation") };
  }

  revalidatePath("/dashboard/plans");
  redirect(`/dashboard/plans/${encodeURIComponent(result.data.id)}?organization=${encodeURIComponent(result.organizationId)}`);
}

export async function updatePlanAction(_state: PlanFormState, data: FormData): Promise<PlanFormState> {
  const organizationId = value(data, "organizationId");
  const planId = value(data, "planId");
  const form = parsePlanForm(data);
  if (!form.ok) return { message: form.priceError ?? "Enter valid plan details." };
  if (!planId) return { message: "Enter valid plan details." };

  const result = await requestCustomerApi<MembershipPlan>({
    path: `/membership-plans/${planId}`,
    organizationId,
    method: "PATCH",
    body: form.payload,
    validateResponse: validateMembershipPlan,
    authorizeOrganization: (organization) => organization.role === "owner",
  });
  if (!result.ok) return { message: failureMessage(result.failure) };
  if (result.data.organizationId.toLowerCase() !== result.organizationId || result.data.id.toLowerCase() !== planId.toLowerCase()) {
    return { message: failureMessage("uncertain-mutation") };
  }

  revalidatePath("/dashboard/plans");
  revalidatePath(`/dashboard/plans/${planId}`);
  redirect(`/dashboard/plans/${encodeURIComponent(result.data.id)}?organization=${encodeURIComponent(result.organizationId)}`);
}
