import {
  GymtrackApiError,
  PUBLIC_PASSWORD_RECOVERY_COMPLETE_PATH,
  PUBLIC_PASSWORD_RECOVERY_PATH,
  requestGymtrackPublicApi,
  type GymtrackApiFetcher,
} from "./server-api.ts";
import { demoRequestRelaySecret } from "./demo-request.ts";
import {
  demoRequestTrustedProxyHops,
  resolveDemoVisitorAddress,
} from "./demo-client-address.ts";
import { readBoundedJsonBody } from "../demo-requests/bounded-body.ts";

const OPERATIONS = {
  request: {
    path: PUBLIC_PASSWORD_RECOVERY_PATH,
    fields: ["email"],
    success: { status: 202, body: "accepted" },
    codes: ["VALIDATION_ERROR", "RATE_LIMITED", "SERVICE_UNAVAILABLE"],
    unconfirmed: "SERVICE_UNAVAILABLE",
  },
  complete: {
    path: PUBLIC_PASSWORD_RECOVERY_COMPLETE_PATH,
    fields: ["secret", "newPassword"],
    success: { status: 200, body: "changed" },
    codes: [
      "VALIDATION_ERROR",
      "PASSWORD_POLICY_REJECTED",
      "LINK_INVALID",
      "SAME_PASSWORD",
      "PASSWORD_NOT_CHANGED",
      "RATE_LIMITED",
      "SERVICE_UNAVAILABLE",
      "OUTCOME_UNKNOWN",
    ],
    unconfirmed: "OUTCOME_UNKNOWN",
  },
} as const;

function reply(status: number, body: Record<string, string>): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function property(value: unknown, name: string): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const found: unknown = Reflect.get(value, name);
  return typeof found === "string" ? found : null;
}

export async function relayPasswordRecovery(
  request: Request,
  operationName: keyof typeof OPERATIONS,
  fetcher?: GymtrackApiFetcher,
): Promise<Response> {
  const operation = OPERATIONS[operationName];
  const read = await readBoundedJsonBody(request);
  const body: Record<string, string> = {};
  for (const name of operation.fields) {
    const value = read.ok ? property(read.value, name) : null;
    if (value === null) return reply(400, { code: "VALIDATION_ERROR" });
    body[name] = value;
  }

  try {
    const response = await requestGymtrackPublicApi(operation.path, {
      body,
      clientAddress: resolveDemoVisitorAddress(request.headers, demoRequestTrustedProxyHops()),
      relaySecret: demoRequestRelaySecret(),
      fetcher,
    });
    if (
      response.status === operation.success.status &&
      property(response.data, "status") === operation.success.body
    ) {
      return reply(response.status, { status: operation.success.body });
    }
    const code = property(response.data, "code");
    return code !== null && (operation.codes as readonly string[]).includes(code)
      ? reply(response.status, { code })
      : reply(503, { code: operation.unconfirmed });
  } catch (error) {
    const unsent = error instanceof GymtrackApiError && error.kind === "unconfigured";
    return reply(503, { code: unsent ? "SERVICE_UNAVAILABLE" : operation.unconfirmed });
  }
}
