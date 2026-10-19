import {
  PUBLIC_DEMO_REQUEST_PATH,
  requestGymtrackPublicApi,
  type GymtrackApiFetcher,
} from "./server-api.ts";
import {
  DEMO_REQUEST_FIELDS,
  type DemoRequestField,
  type DemoRequestValues,
} from "../demo-requests/validation.ts";

/**
 * Server-only relay from the public form to the anonymous API endpoint.
 *
 * It never resolves a Supabase session and never sends `Authorization`. The
 * only credential it may add is the server-to-server relay secret, which lets
 * the API trust the forwarded visitor address for quota bucketing. The
 * deployment-protection bypass stays inside the shared transport.
 *
 * Upstream text is never forwarded. Only the documented status, fixed field
 * codes and a bounded retry hint are returned to the browser.
 */

export type DemoRequestApiFieldError = "REQUIRED" | "INVALID" | "TOO_LONG";
export type DemoRequestApiFieldErrors = Partial<
  Record<DemoRequestField, DemoRequestApiFieldError>
>;

export type DemoRequestRelayResult =
  | { kind: "success"; created: boolean }
  | {
      kind: "invalid";
      fields: DemoRequestApiFieldErrors;
      unknownField: boolean;
      tooLarge: boolean;
    }
  | { kind: "conflict" }
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "unavailable" };

const FIELD_ERRORS: readonly DemoRequestApiFieldError[] = ["REQUIRED", "INVALID", "TOO_LONG"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function fieldErrors(value: unknown): DemoRequestApiFieldErrors {
  const source = asRecord(value);
  if (!source) return {};
  const result: DemoRequestApiFieldErrors = {};
  for (const field of DEMO_REQUEST_FIELDS) {
    const code = source[field];
    if (
      typeof code === "string" &&
      (FIELD_ERRORS as readonly string[]).includes(code)
    ) {
      result[field] = code as DemoRequestApiFieldError;
    }
  }
  return result;
}

function retryAfterSeconds(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 60;
  return Math.min(86_400, Math.max(1, Math.round(parsed)));
}

export function mapDemoRequestResponse(
  status: number,
  data: unknown,
): DemoRequestRelayResult {
  const payload = asRecord(data);
  const code = typeof payload?.code === "string" ? payload.code : undefined;

  if (status === 200 || status === 201) {
    return code === undefined && payload?.status === "pending"
      ? { kind: "success", created: status === 201 }
      : { kind: "unavailable" };
  }
  if (status === 400) {
    return {
      kind: "invalid",
      fields: fieldErrors(payload?.fields),
      unknownField: code === "UNKNOWN_FIELD",
      tooLarge: false,
    };
  }
  if (status === 409) return { kind: "conflict" };
  if (status === 413) {
    return { kind: "invalid", fields: {}, unknownField: false, tooLarge: true };
  }
  if (status === 429) {
    return {
      kind: "rate_limited",
      retryAfterSeconds: retryAfterSeconds(payload?.retryAfterSeconds),
    };
  }
  return { kind: "unavailable" };
}

export function demoRequestRelaySecret(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const secret = env.DEMO_REQUEST_RELAY_SECRET?.trim();
  return secret && secret.length > 0 ? secret : undefined;
}

export interface SubmitDemoRequestInput {
  body: DemoRequestValues;
  idempotencyKey: string;
  clientAddress?: string;
  relaySecret?: string;
  fetcher?: GymtrackApiFetcher;
}

export async function submitDemoRequest(
  input: SubmitDemoRequestInput,
): Promise<DemoRequestRelayResult> {
  try {
    const response = await requestGymtrackPublicApi(PUBLIC_DEMO_REQUEST_PATH, {
      body: input.body,
      idempotencyKey: input.idempotencyKey,
      clientAddress: input.clientAddress,
      relaySecret: input.relaySecret,
      fetcher: input.fetcher,
    });
    return mapDemoRequestResponse(response.status, response.data);
  } catch {
    // Includes unconfigured API URL, network failure, timeout and unreadable
    // response. None of them is proof of success.
    return { kind: "unavailable" };
  }
}
