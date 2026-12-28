import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { MOROCCO_TIME_ZONE } from "../../../../lib/format.ts";
import { lastReminderAnswer, parseLastReminderRequest, type LastReminderOutcome } from "../../_components/member-message/last-reminder.ts";
import { recentReminderWarning } from "../../_components/member-message/reminder-lines.ts";

async function readLastReminder(input: unknown, signal: AbortSignal): Promise<LastReminderOutcome> {
  const request = parseLastReminderRequest(input);
  if (!request) return { result: "unavailable" };
  const { organizationId, memberId, siteId, kind } = request;
  const read = await createCustomerApiRequester()({
    path: `/members/${memberId}/last-reminder?kind=${kind}`,
    organizationId,
    signal,
    validateResponse: lastReminderAnswer(kind),
  });
  if (!read.ok) return { result: "unavailable" };
  if (!read.data) return { result: "ready", warning: null };
  const site = read.organization.sites.find(({ id }) => id.toLowerCase() === siteId.toLowerCase());
  return { result: "ready", warning: recentReminderWarning(read.data, site?.timezone ?? MOROCCO_TIME_ZONE) };
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  return Response.json(await readLastReminder(input, request.signal), { headers: { "Cache-Control": "private, no-store" } });
}
