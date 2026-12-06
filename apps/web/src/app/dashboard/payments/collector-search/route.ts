import { searchLedgerCollectors } from "../data";

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  const result = await searchLedgerCollectors(input, request.signal);
  return Response.json(result, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
