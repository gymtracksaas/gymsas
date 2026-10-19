import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { DemoRequestError } from './demo-requests.contract.js';
import { translateDemoRequestError } from './demo-requests.filter.js';

describe('translateDemoRequestError', () => {
  it('preserves a typed submission error unchanged', () => {
    const original = new DemoRequestError('IDEMPOTENCY_CONFLICT');
    expect(translateDemoRequestError(original)).toBe(original);
  });

  it.each([
    [new BadRequestException('malformed json'), 'VALIDATION_ERROR', 400],
    [new PayloadTooLargeException(), 'PAYLOAD_TOO_LARGE', 413],
  ])('maps a framework error to the documented code', (exception, code, status) => {
    const error = translateDemoRequestError(exception);
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
  });

  it.each([
    [new Error('boom')],
    [new Error('ECONNREFUSED 10.0.0.1:5432')],
    ['not an error'],
  ])('collapses unexpected failures without detail', (exception) => {
    const error = translateDemoRequestError(exception);
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
    expect(error.message).toBe('Service temporarily unavailable');
  });
});
