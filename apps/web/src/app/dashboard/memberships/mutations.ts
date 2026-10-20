import type { CustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import {
  canChangeMembershipPlan,
  canCreateMembershipAtSite,
  canUpdateMembership,
  canUpdateMembershipAtSite,
  membershipFailureMessage,
  membershipForbiddenMessage,
  membershipMutationMatches,
  membershipUpdateBody,
  validateMembership,
  type Membership,
  type MembershipFormFields,
} from "./contracts.ts";

/**
 * The outcome of a membership write.
 *
 * A refusal carries the words the caller must read; an uncertain write
 * carries `outcomeUnknown` so the form blocks a second submission until the
 * record has been checked.
 */
export type MembershipMutationOutcome =
  | { ok: true; membership: Membership; organizationId: string }
  | { ok: false; message: string; outcomeUnknown?: boolean };

/**
 * Create a membership.
 *
 * The API stays the authority: the request carries the live organization and
 * the pre-dispatch check only avoids a call the API would refuse. The fresh
 * context that check used is kept, so a refusal is described by what the role
 * actually holds instead of the generic wording — exactly like the update
 * path. A refusal whose context could not be read keeps the generic message
 * rather than inventing an authorization conclusion. A refusal in a
 * non-active organization names the organization as read-only, because that —
 * not the site or the role's grants — is the reason it was refused.
 */
export async function createMembership(
  request: CustomerApiRequester,
  input: { organizationId: string; siteId: string; memberId: string; fields: MembershipFormFields },
): Promise<MembershipMutationOutcome> {
  let effective: MeContextOrganization | undefined;
  const result = await request<Membership>({
    path: "/memberships",
    organizationId: input.organizationId,
    method: "POST",
    body: { siteId: input.siteId, memberId: input.memberId, ...input.fields },
    validateResponse: validateMembership,
    authorizeOrganization: (organization) => {
      effective = organization;
      return canCreateMembershipAtSite(organization, input.siteId);
    },
  });
  if (!result.ok) {
    // A non-active organization refuses every write, for every role: the
    // organization is read-only, so the refusal is about the organization and
    // not about the site or the role's grants. The API answers the same
    // condition with ORGANIZATION_NOT_ACTIVE, which carries the same wording.
    const readOnlyOrganization = result.failure === "forbidden" &&
      effective !== undefined && effective.status !== "active";
    return {
      ok: false,
      message: readOnlyOrganization
        ? membershipFailureMessage("organization-inactive")
        : membershipFailureMessage(
          result.failure,
          effective ? { organization: effective, capability: "create" } : undefined,
        ),
      ...(result.failure === "uncertain-mutation" ? { outcomeUnknown: true } : {}),
    };
  }
  if (!membershipMutationMatches(result.data, {
    organizationId: result.organizationId,
    siteId: input.siteId,
    memberId: input.memberId,
    ...input.fields,
  })) {
    return { ok: false, message: membershipFailureMessage("uncertain-mutation"), outcomeUnknown: true };
  }
  return { ok: true, membership: result.data, organizationId: result.organizationId };
}

/**
 * Update a membership.
 *
 * The record is read back first, so a permission revoked after the form
 * loaded is caught here with a truthful message instead of a stale optimistic
 * update. The body carries the plan only when the form changed it: a role that
 * may not change the plan gets no plan-named request, because the API would
 * refuse it and would need the `plans.read` co-grant for it.
 */
export async function updateMembership(
  request: CustomerApiRequester,
  input: { organizationId: string; membershipId: string; fields: MembershipFormFields },
): Promise<MembershipMutationOutcome> {
  const current = await request<Membership>({
    path: `/memberships/${input.membershipId}`,
    organizationId: input.organizationId,
    validateResponse: validateMembership,
  });
  if (!current.ok) return { ok: false, message: membershipFailureMessage(current.failure) };
  if (current.data.id.toLowerCase() !== input.membershipId.toLowerCase() ||
      current.data.organizationId.toLowerCase() !== current.organizationId.toLowerCase()) {
    return { ok: false, message: membershipFailureMessage("contract-error") };
  }
  if (!canUpdateMembershipAtSite(current.organization, current.data.siteId)) {
    // Either the role does not hold the grants this operation needs, or it is
    // not assigned to this site. A custom role is told which, because the
    // historical wording names the site and would be untrue for it. Legacy
    // Owner/Manager wording is unchanged.
    const message = current.organization.role === "custom" && !canUpdateMembership(current.organization)
      ? membershipForbiddenMessage(current.organization, "update")
      : "You cannot edit memberships at this site.";
    return { ok: false, message };
  }

  const body = membershipUpdateBody(current.data, input.fields);
  if (body.planId !== undefined && !canChangeMembershipPlan(current.organization)) {
    return { ok: false, message: membershipForbiddenMessage(current.organization, "update") };
  }

  const result = await request<Membership>({
    path: `/memberships/${input.membershipId}`,
    organizationId: current.organizationId,
    method: "PATCH",
    body,
    validateResponse: validateMembership,
    authorizeOrganization: (organization) => canUpdateMembershipAtSite(organization, current.data.siteId),
  });
  if (!result.ok) {
    return {
      ok: false,
      message: membershipFailureMessage(result.failure, { organization: current.organization, capability: "update" }),
      ...(result.failure === "uncertain-mutation" ? { outcomeUnknown: true } : {}),
    };
  }
  if (!membershipMutationMatches(result.data, {
    id: input.membershipId,
    organizationId: current.organizationId,
    siteId: current.data.siteId,
    memberId: current.data.memberId,
    planId: input.fields.planId,
    startDate: input.fields.startDate,
    endDate: input.fields.endDate,
    status: input.fields.status,
  })) {
    return { ok: false, message: membershipFailureMessage("uncertain-mutation"), outcomeUnknown: true };
  }
  return { ok: true, membership: result.data, organizationId: current.organizationId };
}
