import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { checkoutPeriod, invalid, message, linkedReceipt, record, safeId, withReceivedAtText } from "../checkout-response";
import { grantedReceiptMembership } from "../collection-receipt.ts";
import { canCollectCash, canReadCashReceipts, canRenewWithCollect } from "../contracts";
import { parseRenewalOptions } from "../renewal-contract";

async function readCheckout(input: unknown, signal: AbortSignal) {
  if (!input || typeof input !== "object") return invalid;
  const { organizationId, id, kind } = record(input);
  if (typeof organizationId !== "string" || !safeId(organizationId) || typeof id !== "string" || !safeId(id)) return invalid;

  const request = createCustomerApiRequester();
  if (kind === "renew") {
    const result = await request({ organizationId, signal, authorizeOrganization: canRenewWithCollect,
      path: "/membership-deadlines/" + id + "/renewal", validateResponse: parseRenewalOptions });
    return result.ok ? { ok: true as const, kind, options: result.data } : message(result);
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
        paymentId: row.paymentId, state: row.state }), receipt: payload.receipt };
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
        saved = { ok: true as const, data: withReceivedAtText(linkedReceipt(period.data.receipt, paymentId), period.data.period.timeZone) };
      } catch {
        saved = message({ ok: false, failure: "contract-error" });
      }
    }
  }
  return { ok: true as const, kind, period: period.data.period, receipt: saved };
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  const result = await readCheckout(input, request.signal);
  return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
}
