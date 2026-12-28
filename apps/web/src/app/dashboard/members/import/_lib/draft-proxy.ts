import type { GymtrackApiResult } from "@/lib/api/server-api";

export const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function jsonError(code: string, status: number): Response {
  return Response.json({ code }, { status, headers: NO_STORE });
}

export function uuidParam(raw: string | null | undefined): string | null {
  return raw && UUID.test(raw) ? raw.toLowerCase() : null;
}

export function rowNumberParam(raw: string): number | null {
  if (!/^[0-9]+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 2 && value <= 100000 ? value : null;
}

export function pageQueryParam(raw: string | null, max: number): number | undefined | "invalid" {
  if (raw === null || raw === "") return undefined;
  if (!/^[0-9]+$/.test(raw)) return "invalid";
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= max ? value : "invalid";
}

export async function readJsonRecord(request: Request): Promise<Record<string, unknown> | null> {
  const parsed: unknown = await request.json().catch(() => null);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

export function proxiedJson<T>(
  result: GymtrackApiResult<unknown>,
  validate: (value: unknown) => T | null,
  successStatus = 200,
): Response {
  if (!result.ok) {
    const status = result.error.status || 503;
    return jsonError(result.error.code ?? (status === 503 ? "SERVICE_UNAVAILABLE" : "IMPORT_FAILED"), status);
  }
  const validated = validate(result.data);
  if (!validated) return jsonError("MALFORMED_RESPONSE", 502);
  return Response.json(validated, { status: successStatus, headers: NO_STORE });
}
