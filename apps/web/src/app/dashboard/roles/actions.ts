"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { roleDetailHref, staffRoleResponseValidator, validateStaffRoleEditPreview, type RoleFormState, type StaffRoleDefinition, type StaffRoleEditPreview } from "./contracts";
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
    const savedHref = roleDetailHref(outcome.role.id, outcome.organizationId);
    if (data.get("inDialog") === "true") return { message: null, savedHref };
    redirect(savedHref);
  }
  return {
    message: outcome.message,
    ...(outcome.outcomeUnknown === true ? { outcomeUnknown: true } : {}),
    ...(outcome.name !== undefined ? { name: outcome.name } : {}),
    ...(outcome.permissions !== undefined ? { permissions: outcome.permissions } : {}),
  };
}

export async function previewRoleEditAction(input: { organizationId: string; roleId: string; permissions: string[] }): Promise<{ ok: true; unknown: false; message: null; preview: StaffRoleEditPreview } | { ok: false; unknown: boolean; message: string; preview: null }> {
  const response = await createCustomerApiRequester().mutate<StaffRoleEditPreview>({
    path: `/staff-roles/${input.roleId}/permission-edits`, organizationId: input.organizationId,
    method: "POST", body: { permissions: input.permissions },
    validateResponse: (value) => validateStaffRoleEditPreview(value, input.organizationId, input.roleId),
  });
  if (!response.ok) return { ok: false as const, unknown: response.failure === "uncertain-mutation", message: response.failure === "uncertain-mutation" ? "Le résultat de l’aperçu est inconnu. Rechargez le rôle avant de continuer." : "L’aperçu n’a pas pu être préparé. Vérifiez votre accès et réessayez.", preview: null };
  return { ok: true as const, unknown: false, message: null, preview: response.data };
}

export async function confirmRoleEditAction(input: { organizationId: string; roleId: string; intent: string }): Promise<{ ok: true; unknown: false; message: string; role: StaffRoleDefinition } | { ok: false; unknown: boolean; message: string; role: null }> {
  const response = await createCustomerApiRequester().mutate<StaffRoleDefinition>({
    path: `/staff-roles/${input.roleId}/permission-edits/confirm`, organizationId: input.organizationId,
    method: "POST", body: { intent: input.intent }, validateResponse: staffRoleResponseValidator(input.organizationId, input.roleId),
  });
  if (!response.ok) return { ok: false as const, unknown: response.failure === "uncertain-mutation", message: response.failure === "uncertain-mutation" ? "Le résultat de la confirmation est inconnu. Rechargez ce rôle pour vérifier son état avant toute autre modification." : "L’aperçu a expiré ou les personnes concernées ont changé. Préparez un nouvel aperçu.", role: null };
  revalidatePath(`/dashboard/roles/${input.roleId}`);
  return { ok: true as const, unknown: false, message: "Autorisations mises à jour.", role: response.data };
}
