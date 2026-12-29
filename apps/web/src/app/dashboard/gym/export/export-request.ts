import { type GymtrackApiResult, tryRequestGymtrackGymExport } from "../../../../lib/api/server-api.ts";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PASSWORD_LENGTH = 1024;

type RequestExport = (
  password: string,
  init: { organizationId: string },
  signal: AbortSignal,
) => Promise<GymtrackApiResult<ReadableStream<Uint8Array>>>;

function readInput(value: unknown): { organizationId: string; password: string } | null {
  if (!value || typeof value !== "object" || !("organizationId" in value) || !("password" in value)) return null;
  const { organizationId, password } = value;
  if (typeof organizationId !== "string" || !UUID.test(organizationId)) return null;
  if (typeof password !== "string" || !password || password.length > MAX_PASSWORD_LENGTH) return null;
  return { organizationId, password };
}

export async function answerGymExport(request: Request, requestExport: RequestExport = tryRequestGymtrackGymExport): Promise<Response> {
  const input = readInput(await request.json().catch(() => null));
  if (!input) return Response.json({ code: "VALIDATION_ERROR" }, { status: 400, headers: NO_STORE });

  const result = await requestExport(input.password, { organizationId: input.organizationId }, request.signal);
  if (!result.ok) {
    return Response.json(
      { code: result.error.code ?? "SERVICE_UNAVAILABLE" },
      { status: result.error.status || 503, headers: NO_STORE },
    );
  }
  return new Response(result.data, {
    headers: {
      ...NO_STORE,
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="gymtrack-donnees.zip"',
    },
  });
}
