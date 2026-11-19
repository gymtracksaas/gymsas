import { describe, expect, it } from 'vitest';

import {
  demoRequestFingerprint,
  demoRequestKeyHash,
  parseDemoRequestBody,
  parseDemoRequestIdempotencyKey,
  sha256Hex,
} from './demo-requests.validation.js';
import { DemoRequestError } from './demo-requests.contract.js';

const VALID = {
  fullName: '  Salma   El Amrani ',
  email: 'Salma@Example.MA',
  phone: '06 12 34 56 78',
  gymName: '  Atlas   Gym ',
};

describe('parseDemoRequestBody', () => {
  it('normalizes the four approved fields and nothing else', () => {
    const result = parseDemoRequestBody(VALID);
    expect(result).toEqual({
      ok: true,
      input: {
        fullName: 'Salma El Amrani',
        email: 'Salma@example.ma',
        phone: '+212612345678',
        gymName: 'Atlas Gym',
      },
    });
  });

  it.each([
    {},
    { fullName: '', email: '', phone: '', gymName: '' },
    { email: 'a@b.co', phone: '+212612345678', gymName: 'G' },
  ])('marks missing or blank fields as REQUIRED: %j', (body) => {
    const result = parseDemoRequestBody(body);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('VALIDATION_ERROR');
    expect(Object.values(result.fields).every((value) => value === 'REQUIRED')).toBe(true);
  });

  it('rejects a non-string field as INVALID', () => {
    const result = parseDemoRequestBody({ ...VALID, phone: 612345678 });
    expect(result).toEqual({
      ok: false,
      code: 'VALIDATION_ERROR',
      fields: { phone: 'INVALID' },
    });
  });

  it('rejects an over-long field as TOO_LONG without truncating', () => {
    const result = parseDemoRequestBody({ ...VALID, fullName: 'a'.repeat(121) });
    expect(result).toEqual({
      ok: false,
      code: 'VALIDATION_ERROR',
      fields: { fullName: 'TOO_LONG' },
    });
  });

  it('rejects invalid email and phone values', () => {
    const result = parseDemoRequestBody({
      ...VALID,
      email: 'not-an-email',
      phone: '12345',
    });
    expect(result).toEqual({
      ok: false,
      code: 'VALIDATION_ERROR',
      fields: { email: 'INVALID', phone: 'INVALID' },
    });
  });

  it('accepts the displayed formatted phone and bounds raw input separately', () => {
    for (const phone of [
      '06 12 34 56 78',
      '0612345678',
      '+212 6 12 34 56 78',
      '+212612345678',
    ]) {
      const result = parseDemoRequestBody({ ...VALID, phone });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.input.phone).toBe('+212612345678');
    }
    const tooLongRaw = parseDemoRequestBody({ ...VALID, phone: `+1${'2'.repeat(39)}` });
    expect(tooLongRaw).toEqual({
      ok: false,
      code: 'VALIDATION_ERROR',
      fields: { phone: 'TOO_LONG' },
    });

    // The raw bound applies before trimming, so surrounding whitespace cannot
    // hide an over-long input from the client, relay or API.
    const spacedOverBound = `${' '.repeat(27)}+212612345678 `;
    expect(spacedOverBound.length).toBe(41);
    expect(parseDemoRequestBody({ ...VALID, phone: spacedOverBound })).toEqual({
      ok: false,
      code: 'VALIDATION_ERROR',
      fields: { phone: 'TOO_LONG' },
    });
    const spacedAtBound = `${' '.repeat(26)}+212612345678 `;
    expect(spacedAtBound.length).toBe(40);
    expect(parseDemoRequestBody({ ...VALID, phone: spacedAtBound }).ok).toBe(true);
  });

  it.each([
    { status: 'approved' },
    { organizationId: '00000000-0000-4000-8000-000000000001' },
    { role: 'owner' },
    { isAdmin: true },
    { consent: true },
    { id: 'x' },
    { submittedAt: '2026-10-19T00:00:00.000Z' },
  ])('rejects unknown fields instead of ignoring them: %j', (extra) => {
    const result = parseDemoRequestBody({ ...VALID, ...extra });
    expect(result).toEqual({ ok: false, code: 'UNKNOWN_FIELD', fields: {} });
  });

  it.each([[null], [undefined], ['text'], [42], [[]], [[VALID]]])(
    'rejects a non-object body: %j',
    (body) => {
      const result = parseDemoRequestBody(body);
      expect(result).toEqual({ ok: false, code: 'VALIDATION_ERROR', fields: {} });
    },
  );

  it('rejects an object with a non-plain prototype', () => {
    class Payload {
      readonly fullName = VALID.fullName;
    }
    const result = parseDemoRequestBody(new Payload());
    expect(result).toEqual({ ok: false, code: 'VALIDATION_ERROR', fields: {} });
  });
});

describe('parseDemoRequestIdempotencyKey', () => {
  it('accepts a canonical UUID and normalizes case', () => {
    expect(
      parseDemoRequestIdempotencyKey('00000000-0000-4000-8000-0000000000AB'),
    ).toBe('00000000-0000-4000-8000-0000000000ab');
  });

  it.each([[undefined], [null], [''], ['   ']])(
    'requires a key when absent or blank',
    (value) => {
      expect(() => parseDemoRequestIdempotencyKey(value)).toThrowError(
        expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REQUIRED' }),
      );
    },
  );

  it.each([['not-a-uuid'], ['00000000-0000-4000-8000-00000000000'], [42], [['x']]])(
    'rejects a malformed key %j',
    (value) => {
      expect(() => parseDemoRequestIdempotencyKey(value)).toThrowError(
        expect.objectContaining({ code: 'INVALID_IDEMPOTENCY_KEY' }),
      );
    },
  );
});

describe('digests', () => {
  it('hashes the key and never returns the raw value', () => {
    const key = '00000000-0000-4000-8000-000000000001';
    const hash = demoRequestKeyHash(key);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(key);
    expect(sha256Hex(key)).toBe(hash);
  });

  it('produces a stable fingerprint for the normalized body and changes with it', () => {
    const first = parseDemoRequestBody(VALID);
    const second = parseDemoRequestBody({ ...VALID, gymName: 'Atlas Gym 2' });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(demoRequestFingerprint(first.input)).toBe(
      demoRequestFingerprint({
        fullName: 'Salma El Amrani',
        email: 'Salma@example.ma',
        phone: '+212612345678',
        gymName: 'Atlas Gym',
      }),
    );
    expect(demoRequestFingerprint(first.input)).not.toBe(
      demoRequestFingerprint(second.input),
    );
  });
});

describe('DemoRequestError', () => {
  it('carries fixed vocabulary and never the submitted value', () => {
    const error = new DemoRequestError('VALIDATION_ERROR', {
      fields: { email: 'INVALID' },
    });
    expect(error.status).toBe(400);
    expect(error.body).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      code: 'VALIDATION_ERROR',
      message: 'Invalid request',
      fields: { email: 'INVALID' },
    });
  });
});
