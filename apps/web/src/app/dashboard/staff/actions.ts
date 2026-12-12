"use server";

import { revalidatePath } from "next/cache";

import { requestCustomerApi } from "@/lib/api/customer-api";
import {
  validateCreateStaffOutcome,
  validateStaffAssignmentPreview,
  updateStaffAssignmentResponseValidator,
  type CreateStaffOutcome,
  type StaffAssignmentPreview,
  type UpdateStaffAssignmentOutcome,
  deactivateStaffResponseValidator,
  staffFailureMessage,
  type DeactivateStaffOutcome,
} from "./contracts";

export interface CreateStaffState {
  message: string | null;
  outcomeUnknown?: boolean;
  displayName?: string;
  email?: string;
  customRoleId?: string;
  siteIds?: string[];
  idempotencyKey?: string;
}
export type CreateStaffAction = (state: CreateStaffState, data: FormData) => Promise<CreateStaffState>;

const field = (data: FormData, name: string): string => {
  const entry = data.get(name);
  return typeof entry === "string" ? entry.trim() : "";
};

export async function createStaffAction(_state: CreateStaffState, data: FormData): Promise<CreateStaffState> {
  const organizationId = field(data, "organizationId");
  const displayName = field(data, "displayName");
  const email = field(data, "email").toLowerCase();
  const customRoleId = field(data, "customRoleId");
  const idempotencyKey = field(data, "idempotencyKey");
  const siteIds = data.getAll("siteIds").filter((entry): entry is string => typeof entry === "string");
  const preserved = { displayName, email, customRoleId, siteIds, idempotencyKey };
  if (!organizationId || !displayName || !email || !customRoleId || !/^[A-Za-z0-9._:-]{16,200}$/.test(idempotencyKey)) {
    return { ...preserved, message: "Enter a name, email, custom role, and valid site selection." };
  }

  const result = await requestCustomerApi<CreateStaffOutcome>({
    path: "/staff",
    organizationId,
    method: "POST",
    idempotencyKey,
    body: { displayName, email, ...(customRoleId === "cashier" ? { rolePreset: "cashier" } : { customRoleId }), siteIds },
    validateResponse: validateCreateStaffOutcome,
    authorizeOrganization: (organization) => organization.role === "owner" && organization.status === "active",
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { ...preserved, outcomeUnknown: true, message: "The result is unknown. Retry reconciliation with the same details to safely resolve this request." };
    }
    if (customRoleId === "cashier" && result.failure === "conflict") {
      return { ...preserved, message: "Creation conflict. Check for an existing account, a Caissier role with different rights, or a disabled permission." };
    }
    return { ...preserved, message: staffFailureMessage(result.failure) };
  }
  revalidatePath("/dashboard/staff");
  if (result.data.status === "reconciliation_required") {
    return { ...preserved, outcomeUnknown: true, message: "The request needs reconciliation. Retry with the same details; the operation key prevents duplicate accounts." };
  }
  return { message: "Staff account created. The staff member must set a new password at first sign-in. No password is displayed here." };
}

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

export interface AssignmentPreviewResult {
  ok: boolean;
  message: string;
  preview?: StaffAssignmentPreview;
}

/** Owner requests a read-only preview of one exact role/site replacement. */
export async function previewAssignmentAction(input: {
  organizationId: string;
  staffMembershipId: string;
  customRoleId: string;
  siteIds: string[];
}): Promise<AssignmentPreviewResult> {
  if (!input.organizationId || !input.staffMembershipId || !input.customRoleId) {
    return { ok: false, message: "Select one custom role and any sites before previewing." };
  }
  const result = await requestCustomerApi<StaffAssignmentPreview>({
    path: `/staff/${encodeURIComponent(input.staffMembershipId)}/assignment-edits`,
    organizationId: input.organizationId,
    method: "POST",
    body: { customRoleId: input.customRoleId, siteIds: input.siteIds },
    validateResponse: validateStaffAssignmentPreview,
    authorizeOrganization: (organization) => organization.role === "owner" && organization.status === "active",
  });
  if (!result.ok) {
    return { ok: false, message: staffFailureMessage(result.failure) };
  }
  return { ok: true, message: "Review the exact change, then confirm it.", preview: result.data };
}

export interface AssignmentConfirmResult {
  ok: boolean;
  unknown: boolean;
  message: string;
}

/** Owner confirms exactly the reviewed preview; no automatic retry follows. */
export async function confirmAssignmentAction(input: {
  organizationId: string;
  staffMembershipId: string;
  intent: string;
}): Promise<AssignmentConfirmResult> {
  const result = await requestCustomerApi<UpdateStaffAssignmentOutcome>({
    path: `/staff/${encodeURIComponent(input.staffMembershipId)}/assignment-edits/confirm`,
    organizationId: input.organizationId,
    method: "POST",
    body: { intent: input.intent },
    validateResponse: updateStaffAssignmentResponseValidator(input.organizationId, input.staffMembershipId),
    authorizeOrganization: (organization) => organization.role === "owner" && organization.status === "active",
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { ok: false, unknown: true, message: "The result is unknown. Reload this employee before making another change; no automatic retry was sent." };
    }
    if (result.failure === "conflict") {
      return { ok: false, unknown: false, message: "The employee or the selected role changed. Preview the current values again." };
    }
    return { ok: false, unknown: false, message: staffFailureMessage(result.failure) };
  }
  revalidatePath("/dashboard/staff");
  revalidatePath(`/dashboard/staff/${input.staffMembershipId}`);
  return {
    ok: true,
    unknown: false,
    message: result.data.changed
      ? "Role and site access updated. New requests use the new grants immediately."
      : "No change was needed. The reviewed proposal already matches the current assignment.",
  };
}
