import { tryRequestGymtrackImportCancelDraft } from "@/lib/api/server-api";
import { validateImportDraftCancelResult } from "../../../contracts";
import { jsonError, proxiedJson, uuidParam } from "../../../_lib/draft-proxy";

export async function POST(
  request: Request,
  context: { params: Promise<{ draftId: string }> },
) {
  const { draftId: rawDraftId } = await context.params;
  const url = new URL(request.url);
  const organizationId = uuidParam(url.searchParams.get("organization"));
  const draftId = uuidParam(rawDraftId);
  if (!organizationId || !draftId) return jsonError("VALIDATION_ERROR", 400);

  const result = await tryRequestGymtrackImportCancelDraft(draftId, {
    organizationId,
    signal: request.signal,
  });
  return proxiedJson(result, validateImportDraftCancelResult);
}
