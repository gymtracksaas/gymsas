import { tryRequestGymtrackApi } from "@/lib/api/server-api";

const NO_STORE = { "Cache-Control": "private, no-store" };

export { activity as GET, activity as POST };

async function activity(request: Request) {
  const result = await tryRequestGymtrackApi("/session/activity", { method: request.method, signal: request.signal });
  return result.ok
    ? Response.json(result.data, { headers: NO_STORE })
    : new Response(null, { status: result.error.status || 503, headers: NO_STORE });
}
