import { tryRequestGymtrackImportCreateDraft, tryRequestGymtrackImportDrafts } from "@/lib/api/server-api";
import { validateImportDraftCreated, validateImportDraftList } from "../contracts";
import { readBoundedUpload, sanitizeUploadFilename } from "../_lib/import-upload";
import { jsonError, pageQueryParam, proxiedJson, uuidParam } from "../_lib/draft-proxy";

const MAPPING_FIELDS = new Set(["fullName", "firstName", "lastName", "phone", "email", "planName", "endDate"]);

function parseMapping(raw: string | null): Array<string | null> | undefined | "invalid" {
  if (raw === null || raw.trim() === "") return undefined;
  if (raw.length > 4000) return "invalid";
  let parsed: unknown;
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return "invalid";
    }
  } else {
    parsed = trimmed.split(",").map((entry) => (entry === "" || entry === "-" ? null : entry));
  }
  if (!Array.isArray(parsed) || parsed.length > 50) return "invalid";
  const mapping: Array<string | null> = [];
  for (const entry of parsed) {
    if (entry === null || entry === "") {
      mapping.push(null);
    } else if (typeof entry === "string" && MAPPING_FIELDS.has(entry)) {
      mapping.push(entry);
    } else {
      return "invalid";
    }
  }
  return mapping;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const organizationId = uuidParam(url.searchParams.get("organization"));
  const page = pageQueryParam(url.searchParams.get("page"), 100_000);
  const pageSize = pageQueryParam(url.searchParams.get("pageSize"), 50);
  if (!organizationId || page === "invalid" || pageSize === "invalid") return jsonError("VALIDATION_ERROR", 400);

  const result = await tryRequestGymtrackImportDrafts(organizationId, page, pageSize, {
    signal: request.signal,
  });
  return proxiedJson(result, validateImportDraftList);
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const organizationId = uuidParam(url.searchParams.get("organization"));
  const siteId = uuidParam(url.searchParams.get("siteId"));
  const sheet = url.searchParams.get("sheet") || undefined;
  const mapping = parseMapping(url.searchParams.get("mapping"));
  if (!organizationId || !siteId || mapping === "invalid") return jsonError("VALIDATION_ERROR", 400);
  if (sheet !== undefined && sheet.length > 120) return jsonError("VALIDATION_ERROR", 400);

  const body = await readBoundedUpload(request);
  if (body === "too_large") return jsonError("IMPORT_FILE_TOO_LARGE", 413);
  if (body === "empty") return jsonError("IMPORT_FILE_EMPTY", 400);

  const result = await tryRequestGymtrackImportCreateDraft(siteId, sheet, mapping, {
    organizationId,
    binaryBody: body,
    importFilename: sanitizeUploadFilename(request.headers.get("x-import-filename")),
    signal: request.signal,
  });
  return proxiedJson(result, validateImportDraftCreated, 201);
}
