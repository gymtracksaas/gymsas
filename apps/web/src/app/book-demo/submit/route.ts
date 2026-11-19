import { NextResponse } from "next/server";

import {
  demoRequestRelaySecret,
  submitDemoRequest,
} from "../../../lib/api/demo-request.ts";
import {
  demoRequestTrustedProxyHops,
  resolveDemoVisitorAddress,
} from "../../../lib/api/demo-client-address.ts";
import { isIdempotencyKey } from "../../../lib/demo-requests/idempotency.ts";
import {
  BOUNDED_BODY_MAX_BYTES,
  readBoundedJsonBody,
} from "../../../lib/demo-requests/bounded-body.ts";
import {
  DEMO_REQUEST_FIELDS,
  isDemoRequestBody,
  overBoundDemoFields,
} from "../../../lib/demo-requests/validation.ts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = BOUNDED_BODY_MAX_BYTES;
const NO_STORE = { "cache-control": "no-store" } as const;

function failure(status: number, code: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ code, ...extra }, { status, headers: NO_STORE });
}

/**
 * Same-origin relay for the public Book a Demo form.
 *
 * The browser never talks to the API or the database directly. This handler
 * checks the declared size, the exact four-field shape and the retry key, then
 * forwards through the anonymous server transport. The NestJS API remains the
 * validation and authorization boundary; this relay adds no identity.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const read = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) {
    return read.reason === "invalid"
      ? failure(400, "VALIDATION_ERROR")
      : failure(413, "PAYLOAD_TOO_LARGE");
  }
  const payload = read.value;

  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return failure(400, "VALIDATION_ERROR");
  }
  const keys = Object.keys(payload);
  if (
    keys.some((key) => !(DEMO_REQUEST_FIELDS as readonly string[]).includes(key))
  ) {
    return failure(400, "UNKNOWN_FIELD");
  }
  if (!isDemoRequestBody(payload)) {
    return failure(400, "VALIDATION_ERROR");
  }
  const overBound = overBoundDemoFields(payload);
  if (Object.keys(overBound).length > 0) {
    return failure(400, "VALIDATION_ERROR", { fields: overBound });
  }

  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  if (idempotencyKey.trim().length === 0) {
    return failure(400, "IDEMPOTENCY_KEY_REQUIRED");
  }
  if (!isIdempotencyKey(idempotencyKey)) {
    return failure(400, "INVALID_IDEMPOTENCY_KEY");
  }

  const result = await submitDemoRequest({
    body: payload,
    idempotencyKey,
    clientAddress: resolveDemoVisitorAddress(
      request.headers,
      demoRequestTrustedProxyHops(),
    ),
    relaySecret: demoRequestRelaySecret(),
  });

  switch (result.kind) {
    case "success":
      return NextResponse.json(
        { status: "pending" },
        { status: result.created ? 201 : 200, headers: NO_STORE },
      );
    case "invalid":
      return result.tooLarge
        ? failure(413, "PAYLOAD_TOO_LARGE")
        : failure(400, result.unknownField ? "UNKNOWN_FIELD" : "VALIDATION_ERROR", {
            fields: result.fields,
          });
    case "conflict":
      return failure(409, "IDEMPOTENCY_CONFLICT");
    case "rate_limited":
      return NextResponse.json(
        { code: "RATE_LIMITED", retryAfterSeconds: result.retryAfterSeconds },
        {
          status: 429,
          headers: {
            ...NO_STORE,
            "retry-after": String(result.retryAfterSeconds),
          },
        },
      );
    case "unavailable":
      return failure(503, "SERVICE_UNAVAILABLE");
  }
}
