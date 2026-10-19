"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { canCreateMemberAtSite, canEditMemberSite, memberDetailHref, memberResponseValidator, type Member } from "./contracts";

export interface MemberFormState {
  message: string | null;
}

export type MemberFormAction = (state: MemberFormState, data: FormData) => Promise<MemberFormState>;

const EMPTY_STATE: MemberFormState = { message: null };
const value = (data: FormData, key: string): string => {
  const entry = data.get(key);
  return typeof entry === "string" ? entry.trim() : "";
};

function failureMessage(failure: string): string {
  switch (failure) {
    case "unauthenticated": return "Your session has ended. Sign in again.";
    case "forbidden": return "You do not have access to this organization or site.";
    case "validation": return "Check the member details and try again.";
    case "not-found": return "This member is unavailable in the selected organization.";
    case "organization-inactive": return "This organization is read-only while it is inactive.";
    case "conflict": return "This change conflicts with the current member record.";
    case "uncertain-mutation": return "We could not confirm whether the change was saved. Reload the member before trying again.";
    case "contract-error": return "The service returned an unexpected member response.";
    default: return "Members are temporarily unavailable. Try again shortly.";
  }
}

function fields(data: FormData): { firstName: string; lastName: string; phone: string | null; email: string | null; status: "active" | "inactive" } | null {
  const firstName = value(data, "firstName");
  const lastName = value(data, "lastName");
  const status = value(data, "status");
  const phoneValue = value(data, "phone");
  const emailValue = value(data, "email");
  if (!firstName || !lastName || (status !== "active" && status !== "inactive")) return null;
  return { firstName, lastName, phone: phoneValue || null, email: emailValue || null, status };
}

export async function createMemberAction(_state: MemberFormState, data: FormData): Promise<MemberFormState> {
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
    // Fresh-context pre-check only: the API enforces the live members.create
    // grant, site assignment and lifecycle on dispatch. A 403 after this check
    // (e.g. a permission revoked after the context snapshot) surfaces through
    // failureMessage below and recovers on reload, never as a silent success.
    authorizeOrganization: (organization) => canCreateMemberAtSite(organization, siteId),
  });
  if (!result.ok) return { ...EMPTY_STATE, message: failureMessage(result.failure) };

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  redirect(memberDetailHref(result.data.id, result.organizationId));
}

export async function updateMemberAction(_state: MemberFormState, data: FormData): Promise<MemberFormState> {
  const organizationId = value(data, "organizationId");
  const memberId = value(data, "memberId");
  const payload = fields(data);
  if (!payload || !memberId) return { message: "Enter valid member details." };

  const current = await requestCustomerApi<Member>({
    path: `/members/${memberId}`,
    organizationId,
    validateResponse: memberResponseValidator(organizationId, memberId),
  });
  if (!current.ok) return { ...EMPTY_STATE, message: failureMessage(current.failure) };
  // Re-read before writing so a permission revoked after the form loaded is
  // caught here with a truthful message instead of a stale optimistic update.
  if (!canEditMemberSite(current.organization, current.data.siteId)) {
    return { ...EMPTY_STATE, message: "You cannot edit members at this site." };
  }

  const updated = await requestCustomerApi<Member>({
    path: `/members/${memberId}`,
    organizationId: current.organizationId,
    method: "PATCH",
    body: payload,
    validateResponse: memberResponseValidator(current.organizationId, memberId),
    authorizeOrganization: (organization) => canEditMemberSite(organization, current.data.siteId),
  });
  if (!updated.ok) return { ...EMPTY_STATE, message: failureMessage(updated.failure) };

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  revalidatePath(`/dashboard/members/${memberId}`);
  redirect(memberDetailHref(updated.data.id, updated.organizationId));
}
