/**
 * GYM-76 public Book a Demo ("Demander une démo") contract.
 *
 * This is the single definition of the public submission surface. The endpoint
 * is unversioned (`/demo-requests`) because it is a new route; existing
 * `/v1/...` consumers are untouched. The request is a request for review, never
 * an account, organization, role or confirmed appointment.
 *
 * Approved product decisions recorded here (owner answered 2026-10-19):
 *   * D4 — every distinct submission is recorded; there is no email-based
 *     deduplication and no account-existence oracle. Only a replay of the same
 *     technical idempotency key with the same normalized body is collapsed.
 *   * D5 — the entry point is "Demander une démo" and it means a request the
 *     Gymtrack team will review and answer. No scheduling, slot or email
 *     delivery is promised.
 */

/** Unversioned public route. */
export const DEMO_REQUEST_PATH = 'demo-requests';

/** The four Q1 fields. No marketing, consent or scheduling fields are accepted. */
export const DEMO_REQUEST_FIELDS = ['fullName', 'email', 'phone', 'gymName'] as const;
export type DemoRequestField = (typeof DEMO_REQUEST_FIELDS)[number];

export const DEMO_REQUEST_LIMITS = {
  fullName: 120,
  email: 255,
  /** E.164 maximum, including the leading `+`. */
  phone: 16,
  /** Raw typed phone bound before whitespace/separator normalization. */
  phoneInput: 40,
  gymName: 150,
} as const;

/** Per-field validation outcome codes returned to the form. */
export type DemoRequestFieldError = 'REQUIRED' | 'INVALID' | 'TOO_LONG';

export type DemoRequestFieldErrors = Partial<Record<DemoRequestField, DemoRequestFieldError>>;

export interface DemoRequestInput {
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
  readonly gymName: string;
}

export type DemoRequestValidation =
  | { readonly ok: true; readonly input: DemoRequestInput }
  | {
      readonly ok: false;
      readonly code: 'UNKNOWN_FIELD' | 'VALIDATION_ERROR';
      readonly fields: DemoRequestFieldErrors;
    };

/**
 * Cross-instance abuse thresholds. Explicit, deployment-wide and testable:
 * every API instance shares the `private.demo_request_rate_limits` rows, so the
 * limits hold across Vercel instances. `global` is the hard backstop that
 * spoofed or rotated addresses cannot escape.
 */
export const DEMO_REQUEST_RATE_LIMITS = Object.freeze({
  perAddress: Object.freeze({ limit: 5, windowSeconds: 600 }),
  global: Object.freeze({ limit: 60, windowSeconds: 3600 }),
});

/** Quota rows older than this are deleted opportunistically by the API. */
export const DEMO_REQUEST_QUOTA_RETENTION_SECONDS = 86_400;

/**
 * The API accepts at most 8 KiB for this route. Express still parses up to its
 * default bound, so the controller rejects a larger declared body before doing
 * any work; this keeps the public surface deliberately small.
 */
export const DEMO_REQUEST_MAX_BODY_BYTES = 8_192;

/** Fixed, sanitized error codes. No applicant value is ever echoed. */
export type DemoRequestErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNKNOWN_FIELD'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'INVALID_IDEMPOTENCY_KEY'
  | 'IDEMPOTENCY_CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE';

export interface DemoRequestErrorBody {
  readonly statusCode: number;
  readonly error: string;
  readonly code: DemoRequestErrorCode;
  readonly message: string;
  readonly fields?: DemoRequestFieldErrors;
  readonly retryAfterSeconds?: number;
}

const DEFINITIONS: Record<
  DemoRequestErrorCode,
  { status: number; error: string; message: string }
> = {
  VALIDATION_ERROR: { status: 400, error: 'Bad Request', message: 'Invalid request' },
  UNKNOWN_FIELD: { status: 400, error: 'Bad Request', message: 'Invalid request' },
  IDEMPOTENCY_KEY_REQUIRED: {
    status: 400,
    error: 'Bad Request',
    message: 'Idempotency-Key header is required',
  },
  INVALID_IDEMPOTENCY_KEY: {
    status: 400,
    error: 'Bad Request',
    message: 'Idempotency-Key header is invalid',
  },
  IDEMPOTENCY_CONFLICT: {
    status: 409,
    error: 'Conflict',
    message: 'Idempotency key was already used with different request data',
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    error: 'Payload Too Large',
    message: 'Request body is too large',
  },
  RATE_LIMITED: {
    status: 429,
    error: 'Too Many Requests',
    message: 'Too many requests',
  },
  SERVICE_UNAVAILABLE: {
    status: 503,
    error: 'Service Unavailable',
    message: 'Service temporarily unavailable',
  },
};

/**
 * Typed submission error. The message and any `fields` content are fixed
 * vocabulary, never a submitted value, a database error or a provider message.
 */
export class DemoRequestError extends Error {
  readonly code: DemoRequestErrorCode;
  readonly status: number;
  readonly body: DemoRequestErrorBody;

  constructor(
    code: DemoRequestErrorCode,
    options: { fields?: DemoRequestFieldErrors; retryAfterSeconds?: number } = {},
  ) {
    const definition = DEFINITIONS[code];
    super(definition.message);
    this.name = 'DemoRequestError';
    this.code = code;
    this.status = definition.status;
    this.body = {
      statusCode: definition.status,
      error: definition.error,
      code,
      message: definition.message,
      ...(options.fields ? { fields: options.fields } : {}),
      ...(options.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: options.retryAfterSeconds }
        : {}),
    };
  }
}
