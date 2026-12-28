import { tryRequestGymtrackImportInspect } from "@/lib/api/server-api";
import { validateImportInspectResponse } from "../contracts";

const MAX_BYTES = 5_242_880;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

async function readBoundedBytes(request: Request): Promise<Uint8Array | "too_large" | "empty"> {
  const declared = request.headers.get("content-length");
  if (declared && /^[0-9]+$/.test(declared) && Number(declared) > MAX_BYTES) {
    return "too_large";
  }
  const reader = request.body?.getReader();
  if (!reader) return "empty";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    chunks.push(part.value);
  }
  if (size === 0) return "empty";
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function sanitizeFilenameHeader(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replaceAll("\0", "").replace(/[\r\n]/g, "").trim().slice(0, 180);
  return cleaned || undefined;
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const organizationId = url.searchParams.get("organization");
  const siteId = url.searchParams.get("siteId");
  const sheet = url.searchParams.get("sheet") ?? undefined;
  if (!organizationId || !UUID.test(organizationId) || !siteId || !UUID.test(siteId)) {
    return Response.json({ code: "VALIDATION_ERROR" }, { status: 400, headers: NO_STORE });
  }
  if (sheet !== undefined && sheet.length > 120) {
    return Response.json({ code: "VALIDATION_ERROR" }, { status: 400, headers: NO_STORE });
  }

  const body = await readBoundedBytes(request);
  if (body === "too_large") {
    return Response.json({ code: "IMPORT_FILE_TOO_LARGE" }, { status: 413, headers: NO_STORE });
  }
  if (body === "empty") {
    return Response.json({ code: "IMPORT_FILE_EMPTY" }, { status: 400, headers: NO_STORE });
  }

  const result = await tryRequestGymtrackImportInspect(siteId.toLowerCase(), sheet || undefined, {
    organizationId: organizationId.toLowerCase(),
    binaryBody: body,
    importFilename: sanitizeFilenameHeader(request.headers.get("x-import-filename")),
    signal: request.signal,
  });

  if (!result.ok) {
    const status = result.error.status || 503;
    return Response.json({ code: result.error.code ?? "SERVICE_UNAVAILABLE" }, { status, headers: NO_STORE });
  }

  const validated = validateImportInspectResponse(result.data);
  if (!validated) {
    return Response.json({ code: "MALFORMED_RESPONSE" }, { status: 502, headers: NO_STORE });
  }
  return Response.json(validated, { status: 200, headers: NO_STORE });
}
