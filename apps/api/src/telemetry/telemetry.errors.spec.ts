import { describe, expect, it, vi } from 'vitest';

import { setActiveTelemetryRuntime } from './telemetry.runtime.js';
import { reportFilterUnexpectedError } from './telemetry.errors.js';

describe('reportFilterUnexpectedError', () => {
  it.each([400, 401, 403, 404, 409, 429])('skips %d', (status) => {
    const runtime = { reportUnexpectedError: vi.fn() };
    setActiveTelemetryRuntime(runtime as never);
    const request = { method: 'GET', url: '/x' } as never;
    reportFilterUnexpectedError({ request, status, errorCategory: 'x', errorCode: 'Y' });
    expect(runtime.reportUnexpectedError).not.toHaveBeenCalled();
    setActiveTelemetryRuntime(undefined as never);
  });

  it.each([500, 503])('emits once for %d', (status) => {
    const runtime = { reportUnexpectedError: vi.fn() };
    setActiveTelemetryRuntime(runtime as never);
    const request = { method: 'GET', url: '/x' } as never;
    reportFilterUnexpectedError({ request, status, errorCategory: 'cat', errorCode: 'CODE' });
    expect(runtime.reportUnexpectedError).toHaveBeenCalledOnce();
    setActiveTelemetryRuntime(undefined as never);
  });

  it('deduplicates repeated calls for the same request', () => {
    const runtime = { reportUnexpectedError: vi.fn() };
    setActiveTelemetryRuntime(runtime as never);
    const request = { method: 'GET', url: '/x' } as never;
    reportFilterUnexpectedError({ request, status: 500, errorCategory: 'cat', errorCode: 'CODE' });
    reportFilterUnexpectedError({ request, status: 500, errorCategory: 'cat', errorCode: 'CODE' });
    expect(runtime.reportUnexpectedError).toHaveBeenCalledOnce();
    setActiveTelemetryRuntime(undefined as never);
  });

  it('fails open if runtime throws', () => {
    const runtime = {
      reportUnexpectedError: vi.fn(() => {
        throw new Error('boom');
      }),
    };
    setActiveTelemetryRuntime(runtime as never);
    const request = { method: 'GET', url: '/x' } as never;
    expect(() =>
      reportFilterUnexpectedError({ request, status: 500, errorCategory: 'cat', errorCode: 'CODE' }),
    ).not.toThrow();
    setActiveTelemetryRuntime(undefined as never);
  });

  it('emits only allowlisted fields', () => {
    const runtime = { reportUnexpectedError: vi.fn() };
    setActiveTelemetryRuntime(runtime as never);
    const request = { method: 'POST', baseUrl: '/v1', route: { path: '/members' } } as never;
    reportFilterUnexpectedError({ request, status: 500, errorCategory: 'cat', errorCode: 'CODE' });
    const arg = runtime.reportUnexpectedError.mock.calls[0]?.[0];
    expect(arg).toEqual({
      route: '/v1/members',
      method: 'POST',
      status: 500,
      errorCategory: 'cat',
      errorCode: 'CODE',
    });
    expect(Object.keys(arg ?? {}).sort()).toEqual([
      'errorCategory',
      'errorCode',
      'method',
      'route',
      'status',
    ]);
    setActiveTelemetryRuntime(undefined);
  });
});