"use server";

import { revalidatePath } from "next/cache";

import { requestCustomerApi } from "@/lib/api/customer-api";
import {
  deactivateStaffResponseValidator,
  staffFailureMessage,
  type DeactivateStaffOutcome,
} from "./contracts";

export interface DeactivateStaffState {
  message: string | null;
}

export type DeactivateStaffAction = (
  state: DeactivateStaffState,
  data: FormData,
) => Promise<DeactivateStaffState>;

const CONFIRM_VALUE = "confirmed";
const value = (data: FormData, key: string): string => {
  const entry = data.get(key);
  return typeof entry === "string" ? entry.trim() : "";
};

/**
 * Owner confirms deactivation, then the trusted API revokes access.
 *
 * The confirmation is enforced twice: the client form only submits the marker
 * after an explicit confirm step, and this action refuses a submission without
 * it. Authorization stays server-side — the API re-resolves the caller's live
 * Owner membership, so hiding the button is never the control.
 */
export async function deactivateStaffAction(
  _state: DeactivateStaffState,
  data: FormData,
): Promise<DeactivateStaffState> {
  const organizationId = value(data, "organizationId");
  const staffMembershipId = value(data, "staffMembershipId");
  if (!organizationId || !staffMembershipId) {
    return { message: "Choose a staff member to deactivate." };
  }
  if (value(data, "confirm") !== CONFIRM_VALUE) {
    return { message: "Confirm the deactivation before continuing." };
  }

  const result = await requestCustomerApi<DeactivateStaffOutcome>({
    path: `/staff/${staffMembershipId.toLowerCase()}/deactivate`,
    organizationId,
    method: "POST",
    validateResponse: deactivateStaffResponseValidator(organizationId, staffMembershipId),
    authorizeOrganization: (organization) => organization.role === "owner",
  });
  if (!result.ok) return { message: staffFailureMessage(result.failure) };

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/staff");
  revalidatePath(`/dashboard/staff/${staffMembershipId.toLowerCase()}`);
  return {
    message: result.data.changed
      ? "Access to this gym is revoked. The account keeps its sign-in and any other gym memberships."
      : "This staff member was already deactivated.",
  };
}
