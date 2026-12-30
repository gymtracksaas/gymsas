import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { refusedOutcome } from "../../_components/member-message/check.ts";
import { parseReminderPeople, parseReminderQueueRequest, type ReminderQueueOutcome } from "../../_components/member-message/reminder-reads.ts";

async function readQueue(input: unknown, signal: AbortSignal): Promise<ReminderQueueOutcome> {
  const request = parseReminderQueueRequest(input);
  if (!request) return { result: "unavailable" };
  const { organizationId, view, siteId, late, ends } = request;
  const query = new URLSearchParams({ view });
  if (siteId) query.set("siteId", siteId);
  if (late) query.set("late", late);
  if (ends) query.set("ends", ends);
  const read = await createCustomerApiRequester().lookup({
    path: `/membership-deadlines/reminder-queue?${query}`,
    organizationId,
    signal,
    validateResponse: parseReminderPeople,
  });
  return read.ok ? { result: "ready", ...read.data } : refusedOutcome(read.failure);
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  return Response.json(await readQueue(input, request.signal), { headers: { "Cache-Control": "private, no-store" } });
}
