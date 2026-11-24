import { searchMembers } from "../member-search";

export async function POST(request: Request) {
  const input: unknown = await request.json().catch(() => null);
  const result = await searchMembers(input);
  return Response.json(result, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
