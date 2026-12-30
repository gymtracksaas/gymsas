import { feeFields } from "../_lib/fee-confirmation.ts";
import type { CustomerApiRequester } from "@/lib/api/customer-api";
import { parseMembershipCreationAnswer, type MembershipChanged } from "../_lib/membership-creation.ts";
import { priceChangeRefusal } from "../_lib/price-change.ts";
import type { ReceiptSummary } from "../deadlines/receipt.ts";
import {
  canChangeMembershipPlan,
  canUpdateMembershipAtSite,
  membershipAccessChangedMessage,
  membershipFailureMessage,
  membershipForbiddenMessage,
  membershipMutationMatches,
  membershipUpdateBody,
  membershipUpdateForbiddenMessage,
  membershipWriteRefusalMessage,
  validateMembership,
  type Membership,
  type MembershipCreationFields,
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

export type MembershipRecordOutcome =
  | { ok: true; kind: "saved"; id: string; periodId: string; receipt: ReceiptSummary | null; organizationId: string; memberId: string }
  | { ok: true; kind: "changed"; membershipChanged: MembershipChanged }
  | { ok: false; message: string; outcomeUnknown?: boolean; code?: string };

export async function recordMembership(
  request: CustomerApiRequester,
  input: {
    organizationId: string;
    siteId: string;
    idempotencyKey: string;
    fields: MembershipCreationFields;
  },
): Promise<MembershipRecordOutcome> {
  const { fields } = input;
  const result = await request.mutate<ReturnType<typeof parseMembershipCreationAnswer>>({
    path: "/memberships/record",
    organizationId: input.organizationId,
    method: "POST",
    idempotencyKey: input.idempotencyKey,
    body: {
      memberId: fields.memberId,
      siteId: input.siteId,
      planId: fields.planId,
      startDate: fields.startDate,
      endDate: fields.endDate,
      price: fields.price,
      payment: fields.payment,
      ...(fields.pin ? { pin: fields.pin } : {}),
      ...(fields.quoteVersion ? { quoteVersion: fields.quoteVersion } : {}),
      ...(fields.includeInsurance === undefined ? {} : { includeInsurance: fields.includeInsurance }),
      ...(fields.insuranceVersion ? { insuranceVersion: fields.insuranceVersion } : {}),
    ...feeFields(fields),
      ...(fields.priceChange ? { priceChange: fields.priceChange } : {}),
      ...(fields.offerId ? { offerId: fields.offerId } : {}),
    },
    validateResponse: (value) => parseMembershipCreationAnswer(value, fields.payment),
  });
  if (!result.ok) {
    const message = priceChangeRefusal(result, fields.priceChange !== undefined) ?? (result.failure === "forbidden"
      ? membershipAccessChangedMessage()
      : result.failure === "conflict"
        ? "Un abonnement non annulé existe déjà pour ce membre et cette formule sur ces dates. Choisissez d’autres dates ou une autre formule."
        : membershipFailureMessage(result.failure));
    return {
      ok: false,
      message,
      ...(result.code ? { code: result.code } : {}),
      ...(result.failure === "uncertain-mutation" ? { outcomeUnknown: true } : {}),
    };
  }
  if (result.data.kind === "changed") return { ok: true, kind: "changed", membershipChanged: result.data.membershipChanged };
  return {
    ok: true,
    kind: "saved",
    id: result.data.id,
    periodId: result.data.periodId,
    receipt: result.data.receipt,
    organizationId: result.organizationId,
    memberId: fields.memberId,
  };
}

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

  const result = await request.mutate<Membership>({
    path: `/memberships/${input.membershipId}`,
    organizationId: current.organizationId,
    method: "PATCH",
    body,
    validateResponse: validateMembership,
  });
  if (!result.ok) {
    return {
      ok: false,
      message: result.failure === "forbidden"
        ? membershipUpdateForbiddenMessage(current.organization, current.data.siteId)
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
