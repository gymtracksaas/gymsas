import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { DemoRequestError } from './demo-requests.contract.js';
import { DemoRequestExceptionFilter, translateDemoRequestError } from './demo-requests.filter.js';
import { setActiveTelemetryRuntime } from '../telemetry/telemetry.runtime.js';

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

import { HttpException } from '@nestjs/common';

describe('DemoRequestExceptionFilter telemetry', () => {
  it('does not report on 4xx and preserves headers', () => {
    const runtime = { reportUnexpectedError: vi.fn() };
    setActiveTelemetryRuntime(runtime as never);
    const response = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ method: 'POST', path: '/demo-requests' }),
      }),
    } as never;
    new DemoRequestExceptionFilter().catch(new HttpException('x', 400), host);
    expect(runtime.reportUnexpectedError).not.toHaveBeenCalled();
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    setActiveTelemetryRuntime(undefined as never);
  });
});
