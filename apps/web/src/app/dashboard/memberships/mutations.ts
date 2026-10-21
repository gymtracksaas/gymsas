import type { CustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import {
  canChangeMembershipPlan,
  canCreateMembershipAtSite,
  canUpdateMembershipAtSite,
  membershipCreateForbiddenMessage,
  membershipFailureMessage,
  membershipForbiddenMessage,
  membershipMutationMatches,
  membershipUpdateBody,
  membershipUpdateForbiddenMessage,
  membershipWriteRefusalMessage,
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
 * rather than inventing an authorization conclusion. A refusal names its
 * reason in the API's own order: a role that lacks a grant of the route is
 * told which capability it lacks, and a role that holds the route's grants
 * is told that the organization is read-only when it is not active.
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
    // The adapter records whether the request left the browser. A refusal the
    // web decided before dispatching is explained by the caller's context and
    // names the reason. A refusal the API sent after the request was
    // dispatched is NOT explained by that context - the permission may have
    // been revoked in between - so it is described as a change in access
    // rather than by a reason the web cannot prove. Any other failure keeps
    // its own wording, so an outage stays an outage.
    const message = result.failure === "forbidden"
      ? membershipCreateForbiddenMessage(
        effective,
        result.mutationOutcome !== "not-dispatched",
      )
      : membershipFailureMessage(result.failure);
    return {
      ok: false,
      message,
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
 *
 * A refusal names its reason in the API's own order — the role's grants, then
 * the organization state, then the site scope — so a refusal in a non-active
 * organization names the organization as read-only instead of the role's
 * limits.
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
    // The refusal names the reason the API would have answered, in the API's
    // own order: the role's grants, then the organization state, then the
    // site scope. A non-active organization is read-only for every role, so
    // it is named as the reason instead of the role's limits or the site.
    return { ok: false, message: membershipWriteRefusalMessage(current.organization, "update") };
  }

  const body = membershipUpdateBody(current.data, input.fields);
  if (body.planId !== undefined && !canChangeMembershipPlan(current.organization)) {
    return { ok: false, message: membershipForbiddenMessage(current.organization, "update") };
  }

  // The requester holds ONE verified context snapshot for the page load, so
  // the pre-read and the write see the SAME context. A permission revoked on
  // the server AFTER that snapshot is therefore not visible here: the write is
  // still dispatched, the server refuses it, and the refusal cannot be
  // attributed from the snapshot. The context is captured here so that a
  // refusal the snapshot DOES explain - the role no longer holds the grant,
  // the organization is read-only, the site is not assigned - is named with
  // the reason, instead of every refusal being described the same way.
  let effective: MeContextOrganization | undefined;
  const result = await request<Membership>({
    path: `/memberships/${input.membershipId}`,
    organizationId: current.organizationId,
    method: "PATCH",
    body,
    validateResponse: validateMembership,
    authorizeOrganization: (organization) => {
      effective = organization;
      return canUpdateMembershipAtSite(organization, current.data.siteId);
    },
  });
  if (!result.ok) {
    return {
      ok: false,
      // A permission denial is described by the context the requester holds.
      // Any other failure keeps its own wording, so an outage stays an outage
      // and is never presented as a permission problem.
      message: result.failure === "forbidden"
        ? membershipUpdateForbiddenMessage(effective, current.data.siteId)
        : membershipFailureMessage(result.failure),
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
