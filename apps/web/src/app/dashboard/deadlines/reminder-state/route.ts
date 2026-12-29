import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { refusedOutcome } from "../../_components/member-message/check.ts";
import { parseReminderStateRequest, reminderStateAnswer, type ReminderStateOutcome } from "../../_components/member-message/reminder-reads.ts";

async function readState(input: unknown, signal: AbortSignal): Promise<ReminderStateOutcome> {
  const request = parseReminderStateRequest(input);
  if (!request) return { result: "unavailable" };
  const { organizationId, membershipId, view, siteId, periodId, owed } = request;
  const query = new URLSearchParams({ view, siteId, owed: String(owed) });
  if (periodId) query.set("periodId", periodId);
  const read = await createCustomerApiRequester().lookup({
    path: `/membership-deadlines/${membershipId}/reminder-state?${query}`,
    organizationId,
    signal,
    validateResponse: reminderStateAnswer(membershipId),
  });
  return read.ok ? read.data : refusedOutcome(read.failure);
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  return Response.json(await readState(input, request.signal), { headers: { "Cache-Control": "private, no-store" } });
}
