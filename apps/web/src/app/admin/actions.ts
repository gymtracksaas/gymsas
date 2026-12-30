"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  activateAdminOrganization,
  AdminApiError,
  adminApiErrorMessage,
  createAdminSite,
  isAdminSessionFailure,
  revokeOwnerInvitation,
  suspendAdminOrganization,
  updateAdminOrganization,
  updateAdminSite,
} from "@/lib/api/admin";
import {
  isSupportedTimezone,
  TIMEZONE_ERROR_CODE,
  TIMEZONE_ERROR_MESSAGE,
} from "./organizations/_components/create-organization-fields.ts";
import { organizationDetailHref } from "./organizations/_components/organization-directory.ts";
import type { AdminActionState } from "./action-state";

/**
 * Admin Lite mutations (GYM-32).
 *
 * These are the organization-workspace mutations, and they have exactly one
 * consumer: the forms in `admin-forms.tsx`, which the organization detail page
 * renders. Creating an organization is not here — it is owned by the create
 * route next to its own form (`organizations/_actions/create-organization.ts`),
 * so there is one action and one form per flow.
 *
 * Every action re-resolves the verified request auth through the transport
 * adapter, which in turn applies the API's `SupabaseJwtGuard` +
 * `PlatformAdminGuard`. Nothing here trusts a value the browser supplied about
 * identity, role or organization ownership, and nothing here duplicates a
 * backend business rule.
 *
 * `revalidatePath` runs before `redirect` so the destination renders fresh
 * server data in the same round trip.
 */

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function optionalField(formData: FormData, name: string): string | undefined {
  const value = field(formData, name);
  return value.length > 0 ? value : undefined;
}

function refreshOrganization(organizationId: string): void {
  revalidatePath("/admin/organizations");
  revalidatePath(organizationDetailHref(organizationId));
}

/**
 * An expired session is not a validation problem: send the Admin back to
 * `/login` instead of rendering "session expired" inside a dead form. `redirect`
 * throws, so it is safe here — this is inside a `catch`, not a `try`.
 */
function redirectOnSessionFailure(error: unknown): void {
  if (isAdminSessionFailure(error)) redirect("/login");
}

function timezoneRefused(): AdminActionState {
  return { error: null, timezoneError: TIMEZONE_ERROR_MESSAGE };
}

function saveFailure(error: unknown): AdminActionState {
  redirectOnSessionFailure(error);
  if (error instanceof AdminApiError && error.code === TIMEZONE_ERROR_CODE) return timezoneRefused();
  return { error: adminApiErrorMessage(error) };
}

export async function updateOrganizationAction(
  organizationId: string,
  currentTimezone: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const submitted = field(formData, "timezone");
  const timezone = submitted === currentTimezone ? undefined : submitted;
  if (timezone !== undefined && !isSupportedTimezone(timezone)) return timezoneRefused();
  try {
    await updateAdminOrganization(organizationId, {
      name: optionalField(formData, "name"),
      phone: field(formData, "phone"),
      email: field(formData, "email"),
      currency: optionalField(formData, "currency"),
      timezone,
    });
  } catch (error) {
    return saveFailure(error);
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}

export async function createSiteAction(
  organizationId: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const timezone = optionalField(formData, "timezone");
  if (timezone !== undefined && !isSupportedTimezone(timezone)) return timezoneRefused();
  try {
    await createAdminSite(organizationId, {
      name: field(formData, "name"),
      timezone,
    });
  } catch (error) {
    return saveFailure(error);
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}

export async function updateSiteAction(
  organizationId: string,
  siteId: string,
  currentTimezone: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const submitted = field(formData, "timezone");
  const timezone = submitted === currentTimezone ? undefined : submitted;
  if (timezone !== undefined && !isSupportedTimezone(timezone)) return timezoneRefused();
  try {
    await updateAdminSite(organizationId, siteId, {
      name: optionalField(formData, "name"),
      timezone,
    });
  } catch (error) {
    return saveFailure(error);
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}

export async function setOrganizationLifecycleAction(
  organizationId: string,
  command: "activate" | "suspend",
  previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  void previousState;
  const note = command === "activate" ? optionalField(formData, "note") : undefined;
  const reason = command === "suspend" ? field(formData, "reason") : undefined;
  if (command === "suspend" && !reason) {
    return { error: "A suspension reason is required." };
  }
  try {
    if (command === "activate") {
      await activateAdminOrganization(organizationId, note ?? "");
    } else {
      await suspendAdminOrganization(organizationId, reason ?? "");
    }
  } catch (error) {
    redirectOnSessionFailure(error);
    return { error: adminApiErrorMessage(error) };
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}

export async function revokeOwnerInvitationAction(
  organizationId: string,
  invitationId: string,
  previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  // Required by `useActionState`; neither value is read.
  void previousState;
  void formData;
  try {
    await revokeOwnerInvitation(invitationId);
  } catch (error) {
    redirectOnSessionFailure(error);
    return { error: adminApiErrorMessage(error) };
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}
