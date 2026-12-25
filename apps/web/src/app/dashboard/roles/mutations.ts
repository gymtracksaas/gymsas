import type { CustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

import {
  roleFailureMessage,
  roleForbiddenMessage,
  staffRoleResponseValidator,
  type RoleFormState,
  type StaffRoleDefinition,
} from "./contracts.ts";

/**
 * The outcome of a role submission.
 *
 * A refusal carries the words the caller must read; an unresolved write
 * carries `outcomeUnknown`, so the form blocks a second submission until the
 * Owner has checked the role directory. The values the submission carried
 * travel with the outcome, so nothing the Owner typed is lost.
 */
export type RoleSubmissionOutcome =
  | { ok: true; role: StaffRoleDefinition; organizationId: string }
  | {
      ok: false;
      message: string;
      /** The request may or may not have reached the API. */
      outcomeUnknown?: boolean;
      /** The values the submission carried. */
      name?: string;
      permissions?: string[];
    };

/**
 * The Owner creates a role definition (GYM-82).
 *
 * The API stays the authority: the request carries the live organization and
 * the pre-dispatch check only avoids a call the API would refuse. The fresh
 * context that check used is kept, so a refusal is described by what the
 * caller actually is instead of the generic wording — a caller who is not the
 * gym Owner is told that, and an Owner whose organization is not active is
 * told that the organization is read-only.
 *
 * An unresolved outcome is never repeated. A timeout, a server error and a
 * response that does not match the contract all mean the same thing here: the
 * write may or may not have been applied. The form keeps what the Owner
 * entered and blocks the next submission, and the Owner checks the role
 * directory and starts again deliberately.
 */
export async function submitRole(
  request: CustomerApiRequester,
  input: { organizationId: string; name: string; permissions: string[] },
  previous: RoleFormState,
): Promise<RoleSubmissionOutcome> {
  // An unresolved outcome is not a failure this form may repeat: the write may
  // or may not have reached the API. The Owner checks the role directory and
  // starts again from a new form, so nothing is dispatched from here.
  if (previous.outcomeUnknown === true) {
    return {
      ok: false,
      message: previous.message ?? roleFailureMessage("uncertain-mutation"),
      outcomeUnknown: true,
      ...(previous.name !== undefined ? { name: previous.name } : {}),
      ...(previous.permissions !== undefined ? { permissions: previous.permissions } : {}),
    };
  }
  if (!input.organizationId) {
    return { ok: false, message: "Choisissez une salle avant d’enregistrer un rôle." };
  }
  if (!input.name) {
    return { ok: false, message: "Saisissez le nom du rôle." };
  }

  // The context the requester holds is the only evidence about the caller, so
  // it is captured here: a refusal the web decided before dispatching can be
  // explained by it, and a refusal the API sent afterwards cannot.
  let effective: MeContextOrganization | undefined;
  const result = await request<StaffRoleDefinition>({
    path: "/staff-roles",
    organizationId: input.organizationId,
    method: "POST",
    body: { name: input.name, permissions: input.permissions },
    validateResponse: staffRoleResponseValidator(input.organizationId),
    // Fresh-context pre-check only. The API re-resolves the live Owner
    // membership on dispatch, so an Owner membership that was revoked after
    // this page loaded still fails truthfully on submit.
    authorizeOrganization: (organization) => {
      effective = organization;
      return organization.role === "owner" && organization.status === "active";
    },
  });
  if (!result.ok) {
    // The adapter records whether the request left the browser. A refusal the
    // web decided before dispatching is explained by the context it holds and
    // names its reason; a refusal the API sent after the request was
    // dispatched is not explained by that context, so it is described as a
    // change in access rather than by a reason the web cannot prove.
    const message =
      result.failure === "forbidden"
        ? roleForbiddenMessage(
          effective,
          result.mutationOutcome !== "not-dispatched",
        )
        : roleFailureMessage(result.failure);
    return {
      ok: false,
      message,
      ...(result.failure === "uncertain-mutation" ? { outcomeUnknown: true } : {}),
      name: input.name,
      permissions: input.permissions,
    };
  }
  return { ok: true, role: result.data, organizationId: result.organizationId };
}
