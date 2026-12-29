import { tryRequestGymtrackImportRefusedCsv } from "@/lib/api/server-api";
import { jsonError, uuidParam } from "../../../_lib/draft-proxy";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(
  request: Request,
  context: { params: Promise<{ draftId: string }> },
) {
  const { draftId: rawDraftId } = await context.params;
  const url = new URL(request.url);
  const organizationId = uuidParam(url.searchParams.get("organization"));
  const draftId = uuidParam(rawDraftId);
  if (!organizationId || !draftId) return jsonError("VALIDATION_ERROR", 400);

  const result = await tryRequestGymtrackImportRefusedCsv(draftId, {
    organizationId,
  }, request.signal);
  if (!result.ok) {
    const status = result.error.status || 503;
    return Response.json(
      { code: result.error.code ?? (status === 503 ? "SERVICE_UNAVAILABLE" : "IMPORT_FAILED") },
      { status, headers: NO_STORE },
    );
  }

  return new Response(result.data, {
    status: 200,
    headers: {
      ...NO_STORE,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="lignes-refusees-import-membres.csv"',
    },
  });
}
