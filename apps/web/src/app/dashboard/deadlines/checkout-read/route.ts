import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { checkoutPeriod, invalid, message, linkedReceipt, record, safeId } from "../checkout-response";
import { grantedReceiptMembership } from "../collection-receipt.ts";
import { canCollectCash, canReadCashReceipts, canRenewWithoutCollect, canSettleMembershipWithoutCollect } from "../contracts";
import { parseRenewalOptions } from "../renewal-contract";
import { validateMembershipDetailRead } from "../../memberships/validity";
import { memberResponseValidator } from "../../members/contracts";
import { priceFromMinor } from "../../_lib/membership-payment";
import { quoteField } from "../../_lib/quote";

async function memberSummary(
  request: ReturnType<typeof createCustomerApiRequester>,
  organizationId: string,
  memberId: string,
  signal: AbortSignal,
  authorize: (organization: MeContextOrganization) => boolean,
) {
  return request({
    path: `/members/${memberId}?include=membership-summary`,
    organizationId,
    signal,
    authorizeOrganization: authorize,
    validateResponse: memberResponseValidator(organizationId, memberId, { requireMembershipSummary: true }),
  });
}

async function readCheckout(input: unknown, signal: AbortSignal) {
  if (!input || typeof input !== "object") return invalid;
  const { organizationId, id, kind, memberId } = record(input);
  if (typeof organizationId !== "string" || !safeId(organizationId) || typeof id !== "string" || !safeId(id)) return invalid;

  const request = createCustomerApiRequester();
  if (kind === "renew") {
    if (typeof memberId !== "string" || !safeId(memberId)) return invalid;
    const [result, summary] = await Promise.all([
      request({ organizationId, signal, authorizeOrganization: canRenewWithoutCollect,
        path: "/membership-deadlines/" + id + "/renewal", validateResponse: parseRenewalOptions }),
      memberSummary(request, organizationId, memberId, signal, canRenewWithoutCollect),
    ]);
    if (!result.ok) return message(result);
    if (!summary.ok) return message(summary);
    return { ok: true as const, kind, options: result.data, membershipSummary: summary.data.membershipSummary };
  }
  if (kind === "settle") {
    const membership = await request({
      organizationId,
      signal,
      authorizeOrganization: canSettleMembershipWithoutCollect,
      path: `/memberships/${id}?include=relations`,
      validateResponse: validateMembershipDetailRead,
    });
    if (!membership.ok) return message(membership);
    if (membership.data.id.toLowerCase() !== id.toLowerCase() ||
        membership.data.organizationId.toLowerCase() !== organizationId.toLowerCase()) {
      return message({ ok: false, failure: "contract-error" });
    }
    if (membership.data.agreedPriceMinor === null) return message({ ok: false, failure: "contract-error" });
    const summary = await memberSummary(request, organizationId, membership.data.memberId, signal, canSettleMembershipWithoutCollect);
    if (!summary.ok) return message(summary);
    return {
      ok: true as const,
      kind,
      membership: {
        id: membership.data.id,
        memberId: membership.data.memberId,
        siteId: membership.data.siteId,
        planId: membership.data.planId,
        startDate: membership.data.startDate,
        endDate: membership.data.endDate,
        price: priceFromMinor(membership.data.agreedPriceMinor),
        ...quoteField(membership.data.quote),
      },
      membershipSummary: summary.data.membershipSummary,
    };
  }
  if (kind === "receipt") {
    const result = await request({ organizationId, signal, authorizeOrganization: canCollectCash,
      path: "/memberships/" + id + "?include=relations", validateResponse: value => ({ membership: grantedReceiptMembership(value, id) }) });
    if (!result.ok) return message(result);
    const { membership } = result.data;
    return membership ? { ok: true as const, kind, membership } : message({ ok: false, failure: "forbidden" });
  }
  if (kind !== "cash") return invalid;

  const period = await request({ organizationId, signal, authorizeOrganization: organization => canCollectCash(organization) || canReadCashReceipts(organization),
    path: "/membership-periods/" + id + "/checkout",
    validateResponse(value) {
      const payload = record(value);
      const row = record(payload.period);
      if (row.id !== id) throw Error("Wrong period");
      return { period: checkoutPeriod({ timeZone: row.timezone, amount: row.priceMinor, from: row.startsOn, until: row.endsOnExclusive,
        paymentId: row.paymentId, state: row.state, insuranceDue: row.insuranceDue, memberId: row.memberId }), receipt: payload.receipt, ...quoteField(payload.quote) };
    },
  });
  if (!period.ok) return message(period);

  const { paymentId } = period.data.period;
  let saved = null;
  if (paymentId) {
    if (!canReadCashReceipts(period.organization)) {
      saved = message({ ok: false, failure: "forbidden" });
    } else if (period.data.receipt === null) {
      saved = { ok: false as const, message: "Reçu indisponible. Rouvrez la fiche pour réessayer." };
    } else {
      try {
        saved = { ok: true as const, data: linkedReceipt(period.data.receipt, paymentId, period.data.period.timeZone) };
      } catch {
        saved = message({ ok: false, failure: "contract-error" });
      }
    }
  }
  return { ok: true as const, kind, period: period.data.period, receipt: saved, ...quoteField(period.data.quote) };
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  const result = await readCheckout(input, request.signal);
  return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
}
