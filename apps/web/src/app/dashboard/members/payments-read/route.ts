import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { canReadPayments } from "../../deadlines/contracts.ts";
import {
  MEMBER_PAYMENTS_LIMIT,
  memberPaymentsPage,
  parseMemberPaymentsRequest,
  readyMemberPayments,
  type MemberPaymentsOutcome,
} from "../member-payments.ts";

async function readPayments(input: unknown, signal: AbortSignal): Promise<MemberPaymentsOutcome> {
  const read = parseMemberPaymentsRequest(input);
  if (!read) return { result: "unavailable" };
  const query = new URLSearchParams({ memberId: read.memberId, limit: String(MEMBER_PAYMENTS_LIMIT) });
  const page = await createCustomerApiRequester()({
    organizationId: read.organizationId,
    path: `/payments?${query}`,
    signal,
    authorizeOrganization: canReadPayments,
    validateResponse: memberPaymentsPage(read.memberId),
  });
  if (page.ok) return readyMemberPayments(page.data, page.organization.sites);
  if (page.failure === "unauthenticated") return { result: "denied", reason: "session" };
  if (page.failure === "forbidden" || page.failure === "not-found") return { result: "denied", reason: "access" };
  return { result: "unavailable" };
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  return Response.json(await readPayments(input, request.signal), { headers: { "Cache-Control": "private, no-store" } });
}
