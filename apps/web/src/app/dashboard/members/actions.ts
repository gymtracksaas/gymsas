"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { createCustomerApiRequester, requestCustomerApi } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { canCreateMemberAtSite, canEditMemberSite, memberDetailHref, memberFailureMessage, memberResponseValidator, type Member } from "./contracts";
import { registerCollectBody, registerCollectFields, registerCollectFailureMessage, registerCollectValidator, type RegisterCollectResult } from "./register-contract";
import { cashRecovery, type CashRecovery } from "../deadlines/checkout-recovery.ts";

export interface MemberFormState {
  message: string | null;
  outcomeUnknown?: boolean;
}

export type MemberFormAction = (state: MemberFormState, data: FormData) => Promise<MemberFormState>;

export interface RegisterCollectFormState {
  message: string | null;
  outcomeUnknown?: boolean;
  code?: string;
  recovery?: CashRecovery;
  memberId?: string;
  receipt?: RegisterCollectResult["receipt"];
}

const REGISTER_UNCERTAIN_MESSAGE =
  "We could not confirm whether the registration and the cash collection went through. Retry the same operation with the same details to verify its result, or check the member list before collecting again.";

const EMPTY_STATE: MemberFormState = { message: null };

const CREATE_UNCERTAIN_MESSAGE =
  "We could not confirm whether the member was created. Check the member list for this organization before creating another member.";
const UPDATE_UNCERTAIN_MESSAGE =
  "We could not confirm whether the member was saved. Open the member record before trying again.";

const value = (data: FormData, key: string): string => {
  const entry = data.get(key);
  return typeof entry === "string" ? entry.trim() : "";
};

function fields(data: FormData): { firstName: string; lastName: string; phone: string | null; email: string | null; status: "active" | "inactive" } | null {
  const firstName = value(data, "firstName");
  const lastName = value(data, "lastName");
  const status = value(data, "status");
  const phoneValue = value(data, "phone");
  const emailValue = value(data, "email");
  if (!firstName || !lastName || (status !== "active" && status !== "inactive")) return null;
  return { firstName, lastName, phone: phoneValue || null, email: emailValue || null, status };
}

export async function createMemberAction(state: MemberFormState, data: FormData): Promise<MemberFormState> {
  if (state?.outcomeUnknown) return state;
  const organizationId = value(data, "organizationId");
  const siteId = value(data, "siteId");
  const payload = fields(data);
  if (!payload || !siteId) return { message: "Enter a first and last name and choose a site." };

  const result = await requestCustomerApi<Member>({
    path: "/members",
    organizationId,
    method: "POST",
    body: { siteId, ...payload },
    validateResponse: memberResponseValidator(organizationId, undefined, siteId),
    authorizeOrganization: (organization) => canCreateMemberAtSite(organization, siteId),
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { message: CREATE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    return { ...EMPTY_STATE, message: memberFailureMessage(result.failure, result.code) };
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  redirect(memberDetailHref(result.data.id, result.organizationId));
}

export async function registerAndCollectAction(state: RegisterCollectFormState, data: FormData): Promise<RegisterCollectFormState> {
  const fields = registerCollectFields(data);
  if (!fields) return { message: "Enter the member details, choose a site and a plan, and retry." };

  const denial: { reason: "access" | "cash" } = { reason: "access" };
  const result = await requestCustomerApi<RegisterCollectResult>({
    path: "/members/register-and-collect",
    organizationId: fields.organizationId,
    method: "POST",
    idempotencyKey: fields.idempotencyKey,
    body: registerCollectBody(fields),
    validateResponse: registerCollectValidator(fields.organizationId, fields.siteId),
    authorizeOrganization: (organization) => {
      if (!canCreateMemberAtSite(organization, fields.siteId)) return false;
      if (organization.role === "custom" && !registerRoleAllows(organization)) {
        denial.reason = "cash";
        return false;
      }
      return true;
    },
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { message: REGISTER_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    const recovery = cashRecovery(result);
    return { message: registerCollectFailureMessage(result.failure, result.code, denial.reason),
      ...(result.code ? { code: result.code } : {}), ...(recovery ? { recovery } : {}) };
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  revalidatePath("/dashboard/memberships");
  return {
    message: null,
    memberId: result.data.member.id,
    receipt: result.data.receipt,
  };
}

function registerRoleAllows(organization: MeContextOrganization): boolean {
  const granted = organization.customRole?.permissions ?? [];
  return [
    "members.create", "members.read", "plans.read", "memberships.create",
    "memberships.read", "periods.generate", "periods.read", "payments.collect",
  ].every((permission) => granted.includes(permission));
}

export async function updateMemberAction(state: MemberFormState, data: FormData): Promise<MemberFormState> {
  if (state?.outcomeUnknown) return state;
  const organizationId = value(data, "organizationId");
  const memberId = value(data, "memberId");
  const payload = fields(data);
  if (!payload || !memberId) return { message: "Enter valid member details." };

  const request = createCustomerApiRequester();
  const current = await request<Member>({
    path: `/members/${memberId}`,
    organizationId,
    validateResponse: memberResponseValidator(organizationId, memberId),
  });

  if (!current.ok) return { ...EMPTY_STATE, message: memberFailureMessage(current.failure) };

  if (!canEditMemberSite(current.organization, current.data.siteId)) {
    return { ...EMPTY_STATE, message: "You cannot edit members at this site." };
  }

  const updated = await request<Member>({
    path: `/members/${memberId}`,
    organizationId: current.organizationId,
    method: "PATCH",
    body: payload,
    validateResponse: memberResponseValidator(current.organizationId, memberId),
    authorizeOrganization: (organization) => canEditMemberSite(organization, current.data.siteId),
  });
  if (!updated.ok) {

    if (updated.failure === "uncertain-mutation") {
      return { message: UPDATE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    return { ...EMPTY_STATE, message: memberFailureMessage(updated.failure, updated.code) };
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  revalidatePath(`/dashboard/members/${memberId}`);
  redirect(memberDetailHref(updated.data.id, updated.organizationId));
}
