import { type GymtrackApiResult, tryRequestGymtrackReportFile } from "../../../../lib/api/server-api.ts";
import { isReportMonth, reportFileName, type ReportFormat } from "../contracts.ts";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ReportFileBody = { month: string; siteId: string | null; format: ReportFormat };
type RequestFile = (
  body: ReportFileBody,
  init: { organizationId: string },
  signal: AbortSignal,
) => Promise<GymtrackApiResult<ReadableStream<Uint8Array>>>;

const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

function readInput(value: unknown): (ReportFileBody & { organizationId: string }) | null {
  if (!value || typeof value !== "object" || !("organizationId" in value) || !("month" in value) || !("siteId" in value) || !("format" in value)) return null;
  const { organizationId, month, siteId, format } = value;
  if (!isId(organizationId) || !isReportMonth(month) || (siteId !== null && !isId(siteId))) return null;
  return format === "pdf" || format === "csv" ? { organizationId, month, siteId, format } : null;
}

export async function answerReportFile(request: Request, requestFile: RequestFile = tryRequestGymtrackReportFile): Promise<Response> {
  const input = readInput(await request.json().catch(() => null));
  if (!input) return Response.json({ code: "VALIDATION_ERROR" }, { status: 400, headers: NO_STORE });
  const { organizationId, ...body } = input;
  const result = await requestFile(body, { organizationId }, request.signal);
  if (!result.ok) {
    return Response.json(
      { code: result.error.code ?? "SERVICE_UNAVAILABLE" },
      { status: result.error.status || 503, headers: NO_STORE },
    );
  }
  return new Response(result.data, {
    headers: {
      ...NO_STORE,
      "Content-Type": body.format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${reportFileName(body.month, body.format)}"`,
    },
  });
}
