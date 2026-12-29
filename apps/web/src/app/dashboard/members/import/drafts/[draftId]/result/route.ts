import { tryRequestGymtrackImportResult } from "@/lib/api/server-api";
import { validateMemberImportResult } from "../../../contracts";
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

  const after = url.searchParams.get("undoAfter");
  if (after !== null && !/^(0|[1-9]\d{0,4}|100000)$/.test(after)) return jsonError("VALIDATION_ERROR", 400);
  const result = await tryRequestGymtrackImportResult(draftId, {
    organizationId,
    signal: request.signal,
  }, after === null ? undefined : Number(after));
  return proxiedJson(result, validateMemberImportResult);
}
