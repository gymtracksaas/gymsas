"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  AdminApiError,
  adminApiErrorMessage,
  createAdminOrganization,
  isAdminSessionFailure,
} from "@/lib/api/admin";

import {
  parseCreateOrganizationForm,
  readCreateOrganizationFields,
  TIMEZONE_ERROR_CODE,
  TIMEZONE_ERROR_MESSAGE,
} from "../_components/create-organization-fields.ts";
import type { CreateOrganizationActionState } from "../_components/create-organization-form-state.ts";
import { organizationDetailHref } from "../_components/organization-directory.ts";
import {
  describeCreateOrganizationFailure,
  CREATE_ORGANIZATION_INVALID_MESSAGE,
} from "./create-organization-outcome.ts";

/**
 * Create an organization (GYM-32).
 *
 * Re-resolves the verified request auth through the canonical transport, so the
 * API's `SupabaseJwtGuard` and `PlatformAdminGuard` decide this request. The
 * action trusts nothing the browser said about identity, ownership or lifecycle:
 *
 *   - only the five permitted fields are read, so no submitted `status` or
 *     `currency` entry can reach the request body;
 *   - the local shape check runs again here, because a Server Action is
 *     callable directly and the form's HTML constraints are not a boundary;
 *   - failures are classified on the preserved HTTP status and the shared safe
 *     message, never on backend prose;
 *   - the input is echoed back in the state so a recoverable failure keeps what
 *     the Admin typed.
 *
 * On success the action lands on the new organization's detail page, which is
 * where the rest of the onboarding flow continues.
 */
export async function createOrganizationAction(
  _previousState: CreateOrganizationActionState,
  formData: FormData,
): Promise<CreateOrganizationActionState> {
  const parsed = parseCreateOrganizationForm(readCreateOrganizationFields(formData));

  if (!parsed.isValid) {
    return {
      message: CREATE_ORGANIZATION_INVALID_MESSAGE,
      outcome: "invalid",
      values: parsed.values,
      fieldErrors: parsed.fieldErrors,
    };
  }

  let organizationId: string;
  try {
    const created = await createAdminOrganization({
      name: parsed.values.name,
      slug: parsed.values.slug,
      // Blank optional fields are omitted, matching what the request builder
      // accepts, so an empty input is never sent as an empty string.
      phone: parsed.values.phone.length > 0 ? parsed.values.phone : undefined,
      email: parsed.values.email.length > 0 ? parsed.values.email : undefined,
      timezone: parsed.values.timezone.length > 0 ? parsed.values.timezone : undefined,
    });
    organizationId = created.id;
  } catch (error) {
    // An expired session is not a validation problem: send the Admin back to
    // `/login` instead of rendering a dead form. `redirect` throws, so it is
    // safe here — this is inside the `catch`, not a `try`.
    if (isAdminSessionFailure(error)) redirect("/login");

    const refusedTimezone = error instanceof AdminApiError && error.code === TIMEZONE_ERROR_CODE;
    const outcome = describeCreateOrganizationFailure({
      status: error instanceof AdminApiError ? error.status : 0,
      safeMessage: refusedTimezone ? CREATE_ORGANIZATION_INVALID_MESSAGE : adminApiErrorMessage(error),
    });
    return {
      message: outcome.message,
      outcome: outcome.kind,
      values: parsed.values,
      fieldErrors: refusedTimezone ? [{ name: "timezone", message: TIMEZONE_ERROR_MESSAGE }] : [],
    };
  }

  // Refresh the list before redirecting, so the destination's first render is
  // already current.
  revalidatePath("/admin/organizations");
  redirect(organizationDetailHref(organizationId));
}