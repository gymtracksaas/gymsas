import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { MOROCCO_TIME_ZONE } from "../../../../lib/format.ts";
import { canReverseCash } from "../../deadlines/contracts.ts";
import { parseCorrectionReadRequest, parsePaymentCorrection, type CorrectionReadOutcome } from "../correction-contract.ts";

function collectingSite(value: unknown): string | null {
  const payment = (value as { payment?: { collectedSiteId?: unknown } }).payment;
  return typeof payment?.collectedSiteId === "string" ? payment.collectedSiteId.toLowerCase() : null;
}

async function readCorrection(input: unknown, signal: AbortSignal): Promise<CorrectionReadOutcome> {
  const read = parseCorrectionReadRequest(input);
  if (!read) return { result: "unavailable" };
  const answer = await createCustomerApiRequester()({
    organizationId: read.organizationId,
    path: `/payments/${read.paymentId}/correction`,
    signal,
    authorizeOrganization: canReverseCash,
    validateResponse: (value) => ({ correction: parsePaymentCorrection(value, read.paymentId), siteId: collectingSite(value) }),
  });
  if (answer.ok) {
    const { correction, siteId } = answer.data;
    const site = answer.organization.sites.find(({ id }) => id.toLowerCase() === siteId);
    return { result: "ready", correction, timeZone: site?.timezone ?? MOROCCO_TIME_ZONE };
  }
  return ["unauthenticated", "forbidden", "not-found"].includes(answer.failure) ? { result: "denied" } : { result: "unavailable" };
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  return Response.json(await readCorrection(input, request.signal), { headers: { "Cache-Control": "private, no-store" } });
}
