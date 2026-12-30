import { tryRequestGymtrackPreparedImport } from "@/lib/api/server-api";
import { jsonError, uuidParam } from "@/app/dashboard/members/import/_lib/draft-proxy";
import { readBoundedUpload, sanitizeUploadFilename } from "@/app/dashboard/members/import/_lib/import-upload";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, { params }: { params: Promise<{ organizationId: string }> }) {
  const query = new URL(request.url).searchParams;
  const organizationId = uuidParam((await params).organizationId);
  const siteId = uuidParam(query.get("siteId"));
  const action = query.get("action");
  if (!organizationId || !siteId || (action !== "check" && action !== "send")) return jsonError("NOT_FOUND", 400);

  const body = await readBoundedUpload(request);
  if (body === "too_large") return jsonError("IMPORT_FILE_TOO_LARGE", 413);
  if (body === "empty") return jsonError("IMPORT_FILE_EMPTY", 400);

  const result = await tryRequestGymtrackPreparedImport(organizationId, siteId, action, {
    binaryBody: body,
    importFilename: sanitizeUploadFilename(request.headers.get("x-import-filename")),
    signal: request.signal,
  });
  if (!result.ok) return jsonError(result.error.code ?? "SERVICE_UNAVAILABLE", result.error.status || 503);
  return Response.json(result.data, { status: result.status, headers: NO_STORE });
}
