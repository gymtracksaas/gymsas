"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  activateAdminOrganization,
  adminApiErrorMessage,
  createAdminSite,
  isAdminSessionFailure,
  issueOwnerInvitation,
  revokeOwnerInvitation,
  suspendAdminOrganization,
  updateAdminOrganization,
  updateAdminSite,
} from "@/lib/api/admin";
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

export async function updateOrganizationAction(
  organizationId: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  try {
    await updateAdminOrganization(organizationId, {
      name: optionalField(formData, "name"),
      phone: field(formData, "phone"),
      email: field(formData, "email"),
      currency: optionalField(formData, "currency"),
      timezone: optionalField(formData, "timezone"),
    });
  } catch (error) {
    redirectOnSessionFailure(error);
    return { error: adminApiErrorMessage(error), issuedInvitation: null };
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}

export async function createSiteAction(
  organizationId: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  try {
    await createAdminSite(organizationId, {
      name: field(formData, "name"),
      // Blank timezone is omitted so the API inherits the organization timezone.
      timezone: optionalField(formData, "timezone"),
    });
  } catch (error) {
    redirectOnSessionFailure(error);
    return { error: adminApiErrorMessage(error), issuedInvitation: null };
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}

export async function updateSiteAction(
  organizationId: string,
  siteId: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  try {
    await updateAdminSite(organizationId, siteId, {
      name: optionalField(formData, "name"),
      timezone: optionalField(formData, "timezone"),
    });
  } catch (error) {
    redirectOnSessionFailure(error);
    return { error: adminApiErrorMessage(error), issuedInvitation: null };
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
  // `useActionState` requires this signature. Neither value is needed: the
  // command carries no input, and a fresh action state always clears the
  // previous error.
  void previousState;
  void formData;
  try {
    if (command === "activate") {
      await activateAdminOrganization(organizationId);
    } else {
      await suspendAdminOrganization(organizationId);
    }
  } catch (error) {
    redirectOnSessionFailure(error);
    return { error: adminApiErrorMessage(error), issuedInvitation: null };
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}

/**
 * Issues the first Owner invitation, or replaces the pending one.
 *
 * This action deliberately does NOT redirect: the response carries the only
 * copy of the one-time raw token, which the Admin must copy now. The pending
 * list is refreshed in the same round trip via `revalidatePath`.
 */
export async function issueOwnerInvitationAction(
  organizationId: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  let invitation: Awaited<ReturnType<typeof issueOwnerInvitation>>;
  try {
    invitation = await issueOwnerInvitation(
      organizationId,
      field(formData, "email"),
    );
  } catch (error) {
    redirectOnSessionFailure(error);
    return { error: adminApiErrorMessage(error), issuedInvitation: null };
  }

  refreshOrganization(organizationId);
  return {
    error: null,
    issuedInvitation: {
      targetEmail: invitation.targetEmail,
      expiresAt: invitation.expiresAt,
      token: invitation.token,
    },
  };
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
    return { error: adminApiErrorMessage(error), issuedInvitation: null };
  }

  refreshOrganization(organizationId);
  redirect(organizationDetailHref(organizationId));
}
