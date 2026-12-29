import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { refusedOutcome } from "../../_components/member-message/check.ts";
import { parseSavedTexts, parseSavedTextsRequest, type SavedTextsOutcome } from "../../_components/member-message/saved-texts.ts";

async function readTexts(input: unknown, signal: AbortSignal): Promise<SavedTextsOutcome> {
  const request = parseSavedTextsRequest(input);
  if (!request) return { result: "unavailable" };
  const read = await createCustomerApiRequester().lookup({
    path: "/message-texts?include=closure",
    organizationId: request.organizationId,
    signal,
    validateResponse: parseSavedTexts,
  });
  return read.ok ? { result: "ready", items: read.data } : refusedOutcome(read.failure);
}

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  return Response.json(await readTexts(input, request.signal), { headers: { "Cache-Control": "private, no-store" } });
}
