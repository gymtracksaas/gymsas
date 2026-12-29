import { tryRequestGymtrackImportPatchRow } from "@/lib/api/server-api";
import { validateImportDraftRowPatchResult, type ImportDraftRowPatch } from "../../../../contracts";
import { jsonError, proxiedJson, readJsonRecord, rowNumberParam, uuidParam } from "../../../../_lib/draft-proxy";

const FIELD_LIMITS: Record<string, number> = {
  fullName: 200,
  phone: 30,
  email: 255,
  planName: 150,
  endDate: 10,
};
const FIELD_KEYS = new Set(["fullName", "phone", "email", "planName", "endDate"]);

function parseRowPatch(record: Record<string, unknown>): ImportDraftRowPatch | null {
  const keys = Object.keys(record);
  if (keys.length === 0) return null;
  if (Object.hasOwn(record, "skipped")) {
    return typeof record.skipped === "boolean" && keys.length === 1 ? { skipped: record.skipped } : null;
  }
  const patch: ImportDraftRowPatch = {};
  for (const key of keys) {
    if (!FIELD_KEYS.has(key)) return null;
    const value = record[key];
    if (value !== null && (typeof value !== "string" || value.length > (FIELD_LIMITS[key] ?? 0))) return null;
    if (key === "fullName") patch.fullName = value;
    else if (key === "phone") patch.phone = value;
    else if (key === "email") patch.email = value;
    else if (key === "planName") patch.planName = value;
    else if (key === "endDate") patch.endDate = value;
  }
  return patch;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ draftId: string; rowNumber: string }> },
) {
  const { draftId: rawDraftId, rowNumber: rawRowNumber } = await context.params;
  const url = new URL(request.url);
  const organizationId = uuidParam(url.searchParams.get("organization"));
  const draftId = uuidParam(rawDraftId);
  const rowNumber = rowNumberParam(rawRowNumber);
  if (!organizationId || !draftId || rowNumber === null) return jsonError("VALIDATION_ERROR", 400);
  const record = await readJsonRecord(request);
  const patch = record ? parseRowPatch(record) : null;
  if (!patch) return jsonError("VALIDATION_ERROR", 400);

  const result = await tryRequestGymtrackImportPatchRow(draftId, rowNumber, patch, {
    organizationId,
    signal: request.signal,
  });
  return proxiedJson(result, validateImportDraftRowPatchResult);
}
