import { tryRequestGymtrackImportSelection } from "@/lib/api/server-api";
import { validateImportDraftSelectionResult } from "../../../contracts";
import { jsonError, proxiedJson, readJsonRecord, uuidParam } from "../../../_lib/draft-proxy";

type SelectionRequest =
  | { selectedRowNumbers: number[] }
  | { action: "selectFirstReady" };

function parseSelection(record: Record<string, unknown>): SelectionRequest | null {
  const keys = Object.keys(record);
  if (keys.length === 1 && keys[0] === "action") {
    return record.action === "selectFirstReady" ? { action: "selectFirstReady" } : null;
  }
  if (keys.length !== 1 || keys[0] !== "selectedRowNumbers") return null;
  const rows = record.selectedRowNumbers;
  if (!Array.isArray(rows) || rows.length > 2000) return null;
  const selected: number[] = [];
  const seen = new Set<number>();
  for (const entry of rows) {
    if (typeof entry !== "number" || !Number.isInteger(entry) || entry < 2 || entry > 100000 || seen.has(entry)) return null;
    seen.add(entry);
    selected.push(entry);
  }
  return { selectedRowNumbers: selected };
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ draftId: string }> },
) {
  const { draftId: rawDraftId } = await context.params;
  const url = new URL(request.url);
  const organizationId = uuidParam(url.searchParams.get("organization"));
  const draftId = uuidParam(rawDraftId);
  if (!organizationId || !draftId) return jsonError("VALIDATION_ERROR", 400);
  const record = await readJsonRecord(request);
  const selection = record ? parseSelection(record) : null;
  if (!selection) return jsonError("VALIDATION_ERROR", 400);

  const result = await tryRequestGymtrackImportSelection(draftId, selection, {
    organizationId,
    signal: request.signal,
  });
  return proxiedJson(result, validateImportDraftSelectionResult);
}
