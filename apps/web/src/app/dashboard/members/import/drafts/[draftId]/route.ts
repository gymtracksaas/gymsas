import { tryRequestGymtrackImportDraft } from "@/lib/api/server-api";
import { validateImportDraftDetail } from "../../contracts";
import { jsonError, pageQueryParam, proxiedJson, uuidParam } from "../../_lib/draft-proxy";

const STATUSES = new Set(["ready", "duplicate", "error", "skipped"]);

export async function GET(
  request: Request,
  context: { params: Promise<{ draftId: string }> },
) {
  const { draftId: rawDraftId } = await context.params;
  const url = new URL(request.url);
  const organizationId = uuidParam(url.searchParams.get("organization"));
  const draftId = uuidParam(rawDraftId);
  const page = pageQueryParam(url.searchParams.get("page"), 100_000);
  const pageSize = pageQueryParam(url.searchParams.get("pageSize"), 100);
  const rawStatus = url.searchParams.get("status");
  const status = rawStatus && STATUSES.has(rawStatus) ? rawStatus : undefined;
  if (!organizationId || !draftId || page === "invalid" || pageSize === "invalid") {
    return jsonError("VALIDATION_ERROR", 400);
  }
  if (rawStatus !== null && rawStatus !== "" && status === undefined) {
    return jsonError("VALIDATION_ERROR", 400);
  }

  const result = await tryRequestGymtrackImportDraft(
    draftId,
    { status, page, pageSize },
    { organizationId, signal: request.signal },
  );
  return proxiedJson(result, validateImportDraftDetail);
}
