"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { canCreateMemberAtSite, canEditMemberSite, memberDetailHref, memberResponseValidator, type Member } from "./contracts";

export interface MemberFormState {
  message: string | null;
  /**
   * True when a dispatched write could not be confirmed by the API.
   *
   * It is a form-recovery control, not an authorization boundary: it stops
   * THIS form from dispatching the same unresolved write again, and it does
   * not deduplicate a write across a reload, another tab or another client.
   * The API authorizes and persists every dispatched write on its own.
   */
  outcomeUnknown?: boolean;
}

export type MemberFormAction = (state: MemberFormState, data: FormData) => Promise<MemberFormState>;

const EMPTY_STATE: MemberFormState = { message: null };

/**
 * Guidance for a write the API could not confirm.
 *
 * A creation has no known member id, so it points at the authorized list;
 * an update names the record the operator was already editing.
 */
const CREATE_UNCERTAIN_MESSAGE =
  "We could not confirm whether the member was created. Check the member list for this organization before creating another member.";
const UPDATE_UNCERTAIN_MESSAGE =
  "We could not confirm whether the member was saved. Open the member record before trying again.";

const value = (data: FormData, key: string): string => {
  const entry = data.get(key);
  return typeof entry === "string" ? entry.trim() : "";
};

/**
 * Wording for a definite refusal.
 *
 * An uncertain write never reaches this mapping: it carries its own guidance
 * and is reported as unresolved. The case stays so a failure that arrives
 * here another way still gets truthful wording instead of a default.
 */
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

export async function createMemberAction(state: MemberFormState, data: FormData): Promise<MemberFormState> {
  // Recovery guard, not an authorization boundary: an unresolved write is not
  // dispatched again from the same form state. A reload, another tab or a
  // forged state is outside this guard - the API still authorizes and
  // persists every write it receives.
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
    // Fresh-context pre-check only: the API enforces the live members.create
    // grant, site assignment and lifecycle on dispatch. A 403 after this check
    // (e.g. a permission revoked after the context snapshot) surfaces through
    // failureMessage below and recovers on reload, never as a silent success.
    authorizeOrganization: (organization) => canCreateMemberAtSite(organization, siteId),
  });
  if (!result.ok) {
    // A dispatched write the API could not confirm is not a rejection: the
    // member may already exist. The form stops here and asks the operator to
    // look at the authorized list instead of dispatching a second creation.
    if (result.failure === "uncertain-mutation") {
      return { message: CREATE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    return { ...EMPTY_STATE, message: failureMessage(result.failure) };
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  redirect(memberDetailHref(result.data.id, result.organizationId));
}

export async function updateMemberAction(state: MemberFormState, data: FormData): Promise<MemberFormState> {
  // Recovery guard, not an authorization boundary: an unresolved write is not
  // dispatched again from the same form state.
  if (state?.outcomeUnknown) return state;
  const organizationId = value(data, "organizationId");
  const memberId = value(data, "memberId");
  const payload = fields(data);
  if (!payload || !memberId) return { message: "Enter valid member details." };

  const current = await requestCustomerApi<Member>({
    path: `/members/${memberId}`,
    organizationId,
    validateResponse: memberResponseValidator(organizationId, memberId),
  });
  // The read-back is not a write: its failure is a definite refusal, never an
  // unresolved mutation, and no PATCH has been dispatched at this point.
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
  if (!updated.ok) {
    // The PATCH left the browser and the API could not confirm it. The record
    // may already hold the new values, so the form stops and points at the
    // known member instead of dispatching the same PATCH again.
    if (updated.failure === "uncertain-mutation") {
      return { message: UPDATE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    return { ...EMPTY_STATE, message: failureMessage(updated.failure) };
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  revalidatePath(`/dashboard/members/${memberId}`);
  redirect(memberDetailHref(updated.data.id, updated.organizationId));
}
