"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { createCustomerApiRequester, type CustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { canCreateMemberAtSite, memberDetailHref, memberFailureMessage, memberResponseValidator, type Member } from "./contracts";
import { registrationReceiptLookup, type RegistrationReceiptLookup, registerCollectBody, registerCollectFields, registerCollectFailureMessage, registerCollectValidator, type RegisterCollectResult } from "./register-contract";
import { cashRecovery, type CashRecovery } from "../deadlines/checkout-recovery.ts";
import { withRecordedAtText } from "../deadlines/receipt.ts";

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

  const result = await createCustomerApiRequester().mutate<Member>({
    path: "/members",
    organizationId,
    method: "POST",
    body: { siteId, ...payload },
    validateResponse: memberResponseValidator(organizationId, undefined, siteId),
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

export async function lookupRegistrationReceiptAction(
  organizationId: string,
  key: string,
  siteTimeZones?: Record<string, string>,
): Promise<RegistrationReceiptLookup | { status: "unavailable" }> {
  const validKey = typeof key === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key);
  if (!validKey) return { status: "unavailable" };
  const result = await createCustomerApiRequester().lookup({
    path: "/members/register-and-collect/receipt",
    organizationId,
    idempotencyKey: key,
    validateResponse: registrationReceiptLookup,
  });
  if (!result.ok) return { status: "unavailable" };
  if (result.data.status !== "found") return result.data;
  const { receipt } = result.data;
  return { status: "found", receipt: withRecordedAtText(receipt, "en", siteTimeZones?.[receipt.site.id]) };
}

export async function registerAndCollectAction(state: RegisterCollectFormState, data: FormData): Promise<RegisterCollectFormState> {
  const fields = registerCollectFields(data);
  if (!fields) return { message: "Enter the member details, choose a site and a plan, and retry." };

  const request = createCustomerApiRequester();
  const result = await request.mutate<RegisterCollectResult>({
    path: "/members/register-and-collect",
    organizationId: fields.organizationId,
    method: "POST",
    idempotencyKey: fields.idempotencyKey,
    body: registerCollectBody(fields),
    validateResponse: registerCollectValidator(fields.organizationId, fields.siteId),
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { message: REGISTER_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    const denial = result.failure === "forbidden" ? await registerDenial(request, fields.organizationId, fields.siteId) : "access";
    const recovery = cashRecovery(result);
    return { message: registerCollectFailureMessage(result.failure, result.code, denial),
      ...(result.code ? { code: result.code } : {}), ...(recovery ? { recovery } : {}) };
  }

  return {
    message: null,
    memberId: result.data.member.id,
    receipt: withRecordedAtText(result.data.receipt, "en", value(data, "siteTimeZone:" + fields.siteId)),
  };
}

async function registerDenial(request: CustomerApiRequester, organizationId: string, siteId: string): Promise<"access" | "cash"> {
  const context = await request.getContext();
  if (!context.ok) return "access";
  const organization = context.context.organizations.find((item) => item.id.toLowerCase() === organizationId.toLowerCase());
  if (!organization || !canCreateMemberAtSite(organization, siteId)) return "access";
  return organization.role === "custom" && !registerRoleAllows(organization) ? "cash" : "access";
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

  const updated = await createCustomerApiRequester().mutate<Member>({
    path: `/members/${memberId}`,
    organizationId,
    method: "PATCH",
    body: payload,
    validateResponse: memberResponseValidator(organizationId, memberId),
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
