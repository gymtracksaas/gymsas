import { tryRequestGymtrackPhoto } from "@/lib/api/server-api";

const MAX_BYTES = 1_048_576;
const MAX_STORED_BYTES = 50_000;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ETAG = /^"[0-9a-f-]{36}"$/;
const CACHED_ETAG = /^(?:W\/)?("[0-9a-f-]{36}")$/;
const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

async function photoBytes(request: Request): Promise<Uint8Array | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function handlePhotoRoute(request: Request, kind: "members" | "staff" | "me", id?: string) {
  const organizationId = kind === "me" ? undefined : new URL(request.url).searchParams.get("organization");
  if (kind !== "me" && (!id || !UUID.test(id) || !organizationId || !UUID.test(organizationId))) {
    return new Response(null, { status: 400, headers: NO_STORE });
  }
  if (kind === "staff" && request.method !== "GET") return new Response(null, { status: 405, headers: NO_STORE });
  if (!(["GET", "PUT", "DELETE"] as string[]).includes(request.method)) {
    return new Response(null, { status: 405, headers: NO_STORE });
  }
  let binaryBody: Uint8Array | undefined;
  let binaryContentType: string | undefined;
  if (request.method === "PUT") {
    binaryContentType = request.headers.get("content-type") ?? undefined;
    if (!binaryContentType || !TYPES.has(binaryContentType)) return new Response(null, { status: 400, headers: NO_STORE });
    const bytes = await photoBytes(request);
    if (!bytes) return new Response(null, { status: 413, headers: NO_STORE });
    if (bytes.byteLength === 0) return new Response(null, { status: 400, headers: NO_STORE });
    binaryBody = bytes;
  }
  const cached = request.method === "GET" ? CACHED_ETAG.exec(request.headers.get("if-none-match") ?? "")?.[1] : undefined;
  const result = await tryRequestGymtrackPhoto(`/profile-photos/${kind}${id ? `/${id.toLowerCase()}` : ""}`, {
    method: request.method,
    ...(organizationId ? { organizationId } : {}),
    ...(binaryBody ? { binaryBody, binaryContentType } : {}),
    ...(cached ? { ifNoneMatch: cached } : {}),
    signal: request.signal,
  });
  if (!result.ok) return new Response(null, { status: result.error.status || 503, headers: NO_STORE });
  if (request.method === "DELETE") return new Response(null, { status: 204, headers: NO_STORE });
  if (request.method === "PUT") {
    const saved: unknown = await result.data.json().catch(() => null);
    const photoVersion = saved && typeof saved === "object" && "photoVersion" in saved ? saved.photoVersion : null;
    if (typeof photoVersion !== "string" || !UUID.test(photoVersion)) return new Response(null, { status: 502, headers: NO_STORE });
    return Response.json({ photoVersion }, { headers: NO_STORE });
  }
  const etag = result.data.headers.get("etag") ?? "";
  if (!ETAG.test(etag)) return new Response(null, { status: 502, headers: NO_STORE });
  const headers = { ...NO_STORE, "Cache-Control": "private, no-cache", ETag: etag };
  if (result.status === 304) return new Response(null, { status: 304, headers });
  if (result.data.headers.get("content-type")?.split(";", 1)[0] !== "image/webp") {
    return new Response(null, { status: 502, headers: NO_STORE });
  }
  const bytes = await result.data.arrayBuffer().catch(() => null);
  if (!bytes || bytes.byteLength > MAX_STORED_BYTES) return new Response(null, { status: 502, headers: NO_STORE });
  return new Response(bytes, { status: 200, headers: { ...headers, "Content-Type": "image/webp" } });
}
