import { createHash } from 'node:crypto';

import {
  email as normalizeEmail,
  phone as normalizePhone,
  UUID_PATTERN,
} from '../customer-domain/validation/scalars.js';
import {
  DEMO_REQUEST_FIELDS,
  DEMO_REQUEST_LIMITS,
  DemoRequestError,
  type DemoRequestField,
  type DemoRequestFieldError,
  type DemoRequestFieldErrors,
  type DemoRequestInput,
  type DemoRequestValidation,
} from './demo-requests.contract.js';

/** Collapse runs of whitespace and trim; never truncate silently. */
function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function plainBody(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function textField(
  raw: unknown,
  max: number,
  errors: DemoRequestFieldErrors,
  field: DemoRequestField,
): string {
  if (raw === undefined || raw === null || raw === '') {
    errors[field] = 'REQUIRED';
    return '';
  }
  if (typeof raw !== 'string') {
    errors[field] = 'INVALID';
    return '';
  }
  const value = collapseWhitespace(raw);
  if (value.length === 0) {
    errors[field] = 'REQUIRED';
    return '';
  }
  if (value.length > max) {
    errors[field] = 'TOO_LONG';
    return '';
  }
  return value;
}

function scalarField<T>(
  raw: unknown,
  field: DemoRequestField,
  errors: DemoRequestFieldErrors,
  normalize: (value: unknown) => T,
  tooLong: (value: string) => boolean,
): string {
  if (raw === undefined || raw === null || raw === '') {
    errors[field] = 'REQUIRED';
    return '';
  }
  if (typeof raw !== 'string') {
    errors[field] = 'INVALID';
    return '';
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    errors[field] = 'REQUIRED';
    return '';
  }
  if (tooLong(trimmed)) {
    errors[field] = 'TOO_LONG';
    return '';
  }
  try {
    return String(normalize(trimmed));
  } catch {
    // The shared validator's exact reason is deliberately discarded: the form
    // receives one fixed field code, never provider or regex detail.
    errors[field] = 'INVALID';
    return '';
  }
}

/**
 * Phone needs its own path: the displayed international example contains
 * separators, so the raw typed length is bounded separately and only the
 * normalized E.164 value is held to the 16-character limit.
 */
function phoneField(
  raw: unknown,
  errors: DemoRequestFieldErrors,
): string {
  if (raw === undefined || raw === null || raw === '') {
    errors.phone = 'REQUIRED';
    return '';
  }
  if (typeof raw !== 'string') {
    errors.phone = 'INVALID';
    return '';
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    errors.phone = 'REQUIRED';
    return '';
  }
  if (trimmed.length > DEMO_REQUEST_LIMITS.phoneInput) {
    errors.phone = 'TOO_LONG';
    return '';
  }
  try {
    const normalized = String(normalizePhone(trimmed));
    if (normalized.length > DEMO_REQUEST_LIMITS.phone) {
      errors.phone = 'TOO_LONG';
      return '';
    }
    return normalized;
  } catch {
    errors.phone = 'INVALID';
    return '';
  }
}

/**
 * Validate and normalize one public body.
 *
 * Unknown keys are rejected as a whole (no partial write), the four approved
 * fields are normalized with the same rules the customer domain already uses
 * for email and phone, and no input can add a status, organization or role.
 */
export function parseDemoRequestBody(raw: unknown): DemoRequestValidation {
  if (!plainBody(raw)) {
    return { ok: false, code: 'VALIDATION_ERROR', fields: {} };
  }
  const keys = Object.keys(raw);
  if (
    keys.some((key) => !(DEMO_REQUEST_FIELDS as readonly string[]).includes(key))
  ) {
    return { ok: false, code: 'UNKNOWN_FIELD', fields: {} };
  }

  const errors: DemoRequestFieldErrors = {};
  const fullName = textField(raw.fullName, DEMO_REQUEST_LIMITS.fullName, errors, 'fullName');
  const gymName = textField(raw.gymName, DEMO_REQUEST_LIMITS.gymName, errors, 'gymName');
  const email = scalarField(
    raw.email,
    'email',
    errors,
    normalizeEmail,
    (value) => value.length > DEMO_REQUEST_LIMITS.email,
  );
  const phone = phoneField(raw.phone, errors);

  if (Object.keys(errors).length > 0) {
    return { ok: false, code: 'VALIDATION_ERROR', fields: errors };
  }
  return { ok: true, input: { fullName, email, phone, gymName } };
}

/**
 * The client's opaque technical retry key. A missing key is a client contract
 * error; a malformed one is rejected rather than normalized. The raw key is
 * only ever hashed before storage.
 */
export function parseDemoRequestIdempotencyKey(raw: unknown): string {
  if (raw === undefined || raw === null) {
    throw new DemoRequestError('IDEMPOTENCY_KEY_REQUIRED');
  }
  if (typeof raw !== 'string') {
    throw new DemoRequestError('INVALID_IDEMPOTENCY_KEY');
  }
  if (raw.trim().length === 0) {
    throw new DemoRequestError('IDEMPOTENCY_KEY_REQUIRED');
  }
  if (!UUID_PATTERN.test(raw)) {
    throw new DemoRequestError('INVALID_IDEMPOTENCY_KEY');
  }
  return raw.toLowerCase();
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Stable digest of the client key; the raw key never reaches the database. */
export function demoRequestKeyHash(idempotencyKey: string): string {
  return sha256Hex(idempotencyKey);
}

/**
 * Stable digest of the normalized submission. It lets a same-key retry with a
 * different body be rejected without reading applicant PII back.
 */
export function demoRequestFingerprint(input: DemoRequestInput): string {
  return sha256Hex(
    JSON.stringify([input.fullName, input.email, input.phone, input.gymName]),
  );
}

/** Test/tooling helper: the fixed field-error vocabulary, never a value. */
export function fieldError(value: unknown): DemoRequestFieldError | undefined {
  return value === 'REQUIRED' || value === 'INVALID' || value === 'TOO_LONG'
    ? value
    : undefined;
}
