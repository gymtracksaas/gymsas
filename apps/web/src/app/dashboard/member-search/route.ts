import { searchWorkspaceMembers } from "../member-search";

export async function POST(request: Request) {
  if (request.signal.aborted) {
    return new Response(null, { status: 499 });
  }
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    input = null;
  }
  const result = await searchWorkspaceMembers(input, request.signal);
  if (request.signal.aborted) {
    return new Response(null, { status: 499 });
  }
  return Response.json(result, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
