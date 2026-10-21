"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { roleDetailHref, type RoleFormState } from "./contracts";
import { submitRole } from "./mutations";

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
 *
 * The submission itself lives in `mutations.ts`, so the outcomes it decides
 * — an unresolved write that must not be repeated, a refused write that
 * names its reason — are ordinary values that can be exercised without a
 * browser.
 */
export async function createRoleAction(
  state: RoleFormState,
  data: FormData,
): Promise<RoleFormState> {
  const outcome = await submitRole(
    createCustomerApiRequester(),
    {
      organizationId: value(data, "organizationId"),
      name: value(data, "name"),
      permissions: data
        .getAll("permissions")
        .filter((entry): entry is string => typeof entry === "string"),
    },
    state,
  );
  if (outcome.ok) {
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/roles");
    redirect(roleDetailHref(outcome.role.id, outcome.organizationId));
  }
  return {
    message: outcome.message,
    ...(outcome.outcomeUnknown === true ? { outcomeUnknown: true } : {}),
    ...(outcome.name !== undefined ? { name: outcome.name } : {}),
    ...(outcome.permissions !== undefined ? { permissions: outcome.permissions } : {}),
  };
}
