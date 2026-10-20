"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requestCustomerApi } from "@/lib/api/customer-api";
import {
  roleDetailHref,
  roleFailureMessage,
  staffRoleResponseValidator,
  type StaffRoleDefinition,
} from "./contracts";

export interface RoleFormState {
  message: string | null;
}

export type RoleFormAction = (
  state: RoleFormState,
  data: FormData,
) => Promise<RoleFormState>;

const EMPTY_STATE: RoleFormState = { message: null };
const value = (data: FormData, key: string): string => {
  const entry = data.get(key);
  return typeof entry === "string" ? entry.trim() : "";
};

/**
 * The Owner creates a role definition (GYM-82).
 *
 * The action validates its own input, relays through the existing customer
 * API path and lets the API decide the truth: the live Owner membership, the
 * organization lifecycle, the permission catalogue and the per-organization
 * name uniqueness are all enforced there. The browser never queries a business
 * table and never decides that a permission may be stored.
 *
 * A permission key the form rendered but the API no longer accepts (a domain
 * binding that has not landed, or one that was withdrawn) fails with the
 * ordinary validation message instead of being silently dropped.
 */
export async function createRoleAction(
  _state: RoleFormState,
  data: FormData,
): Promise<RoleFormState> {
  const organizationId = value(data, "organizationId");
  const name = value(data, "name");
  const permissions = data
    .getAll("permissions")
    .filter((entry): entry is string => typeof entry === "string");
  if (!organizationId) {
    return { ...EMPTY_STATE, message: "Choose an organization before saving a role." };
  }
  if (!name) {
    return { ...EMPTY_STATE, message: "Enter a name for the role." };
  }

  const result = await requestCustomerApi<StaffRoleDefinition>({
    path: "/staff-roles",
    organizationId,
    method: "POST",
    body: { name, permissions },
    validateResponse: staffRoleResponseValidator(organizationId),
    // Fresh-context pre-check only. The API re-resolves the live Owner
    // membership on dispatch, so an Owner membership that was revoked after
    // this page loaded still fails truthfully on submit.
    authorizeOrganization: (organization) =>
      organization.role === "owner" && organization.status === "active",
  });
  if (!result.ok) return { ...EMPTY_STATE, message: roleFailureMessage(result.failure) };

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/roles");
  redirect(roleDetailHref(result.data.id, result.organizationId));
}
