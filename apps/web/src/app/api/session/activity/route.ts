import { tryRequestGymtrackApi } from "@/lib/api/server-api";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  const result = await tryRequestGymtrackApi("/session/activity", { method: "POST", signal: request.signal });
  return result.ok
    ? Response.json(result.data, { headers: NO_STORE })
    : new Response(null, { status: result.error.status || 503, headers: NO_STORE });
}
