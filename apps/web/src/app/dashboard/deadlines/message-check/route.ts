import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { parseMessageCheckAnswer, parseMessageCheckRequest, refusedOutcome, type MessageCheckOutcome } from "../../_components/member-message/check.ts";

async function checkMessage(input: unknown, signal: AbortSignal): Promise<MessageCheckOutcome> {
  const request = parseMessageCheckRequest(input);
  if (!request) return { result: "unavailable" };
  const { organizationId, membershipId, check } = request;
  const answer = await createCustomerApiRequester().mutate({
    path: "/membership-deadlines/" + membershipId + "/message-check",
    organizationId,
    method: "POST",
    body: check,
    signal,
    validateResponse: (value) => parseMessageCheckAnswer(value, check.purpose),
  });
  return answer.ok ? answer.data : refusedOutcome(answer.failure);
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  return Response.json(await checkMessage(input, request.signal), { headers: { "Cache-Control": "private, no-store" } });
}
