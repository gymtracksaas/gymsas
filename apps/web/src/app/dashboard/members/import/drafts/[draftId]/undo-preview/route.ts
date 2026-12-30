import { tryRequestGymtrackImportUndoPreview } from "@/lib/api/server-api";
import { validateMemberImportUndoPreview } from "../../../contracts";
import { jsonError, proxiedJson, uuidParam } from "../../../_lib/draft-proxy";

export async function GET(
  request: Request,
  context: { params: Promise<{ draftId: string }> },
) {
  const { draftId: rawDraftId } = await context.params;
  const url = new URL(request.url);
  const organizationId = uuidParam(url.searchParams.get("organization"));
  const draftId = uuidParam(rawDraftId);
  if (!organizationId || !draftId) return jsonError("VALIDATION_ERROR", 400);

  const rawGroup = url.searchParams.get("group");
  if (rawGroup !== null && rawGroup !== "" && rawGroup !== "kept" && rawGroup !== "removable") {
    return jsonError("VALIDATION_ERROR", 400);
  }
  const group = rawGroup === "kept" || rawGroup === "removable" ? rawGroup : undefined;
  const rawAfter = url.searchParams.get("after");
  let after: number | undefined;
  if (rawAfter !== null && rawAfter !== "") {
    if (!/^(0|[1-9]\d{0,9})$/.test(rawAfter)) return jsonError("VALIDATION_ERROR", 400);
    const value = Number(rawAfter);
    if (!Number.isSafeInteger(value) || value > 2_147_483_647) {
      return jsonError("VALIDATION_ERROR", 400);
    }
    after = value;
  }

  const result = await tryRequestGymtrackImportUndoPreview(draftId, {
    organizationId,
    signal: request.signal,
  }, group, after);
  return proxiedJson(result, validateMemberImportUndoPreview);
}
