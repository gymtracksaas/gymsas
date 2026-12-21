import { ForbiddenException, HttpStatus } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  setActiveTelemetryRuntime,
  type TelemetryRuntime,
} from '../telemetry/telemetry.runtime.js';

import { DemoRequestError } from './demo-requests.contract.js';
import { DemoRequestScopedExceptionFilter } from './demo-requests.global-filter.js';

/**
 * The global filter translates the public intake failures and leaves every
 * other route to the stock Nest filter.
 *
 * The Admin review routes used to live under the same path prefix as the
 * public intake, and a prefix match rewrote their 403/404/409 answers into a
 * public 503. The scope is the operation, so the test asserts the delegation
 * itself rather than only the translated answer.
 */
function filterHarness() {
  const replies: Array<{ body: unknown; status: number }> = [];
  const adapterHost = {
    httpAdapter: {
      reply: (_response: unknown, body: unknown, status: number) => {
        replies.push({ body, status });
      },
      isHeadersSent: () => false,
      end: () => undefined,
    },
  };
  const filter = new DemoRequestScopedExceptionFilter(
    adapterHost as never,
  );
  const response = {
    setHeader: vi.fn(),
    status: vi.fn(() => response),
    json: vi.fn((body: unknown) => {
      replies.push({ body, status: 0 });
    }),
  };
  const request = { method: 'POST', path: '/demo-requests' };
  const host = {
    getArgByIndex: (index: number) => (index === 0 ? request : response),
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  };
  return {
    replies,
    response,
    request,
    catch(exception: unknown) {
      filter.catch(exception, host as never);
    },
  };
}

describe('DemoRequestScopedExceptionFilter', () => {
  it('translates a failure of the public intake operation', () => {
    const harness = filterHarness();
    Object.assign(harness.request, { method: 'POST', path: '/demo-requests' });
    harness.catch(new DemoRequestError('IDEMPOTENCY_CONFLICT'));
    expect(harness.replies).toHaveLength(1);
    expect(harness.response.status).toHaveBeenCalledWith(409);
    expect(harness.replies[0].body).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('delegates every other route to the stock filter', () => {
    for (const request of [
      { method: 'GET', path: '/demo-requests' },
      { method: 'GET', path: '/admin/applications' },
      { method: 'POST', path: '/demo-requests/2b1f0f0a-0000-4000-8000-000000000001/reject' },
      { method: 'POST', path: '/members' },
    ]) {
      const harness = filterHarness();
      Object.assign(harness.request, request);
      harness.catch(new ForbiddenException('Platform Admin access required'));
      // The stock filter answers with the Nest error shape, not the public
      // intake vocabulary.
      expect(harness.replies).toHaveLength(1);
      expect(harness.replies[0].status).toBe(HttpStatus.FORBIDDEN);
      expect(harness.replies[0].body).not.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(harness.response.status).not.toHaveBeenCalled();
    }
  });
});

describe('DemoRequestScopedExceptionFilter transient database failures', () => {
  function filterFor(headersSent: boolean) {
    const reply = vi.fn();
    const response = { setHeader: vi.fn(), destroy: vi.fn(), writableEnded: false };
    const filter = new DemoRequestScopedExceptionFilter({
      httpAdapter: { reply, isHeadersSent: () => headersSent, end: vi.fn() },
    } as never);
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', path: '/members' }),
        getResponse: () => response,
      }),
    };
    return { reply, response, catch: (error: unknown) => filter.catch(error, host as never) };
  }

  it('answers a statement timeout with an uncached 503', () => {
    const harness = filterFor(false);
    harness.catch(Object.assign(new Error('synthetic timeout'), { code: '57014' }));
    expect(harness.reply).toHaveBeenCalledExactlyOnceWith(
      harness.response,
      { statusCode: 503, code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable' },
      503,
    );
    expect(harness.response.destroy).not.toHaveBeenCalled();
  });

  it('closes a response whose headers were already sent', () => {
    const harness = filterFor(true);
    harness.catch(Object.assign(new Error('synthetic timeout'), { code: '57014' }));
    expect(harness.reply).not.toHaveBeenCalled();
    expect(harness.response.destroy).toHaveBeenCalledOnce();
  });
});

describe('DemoRequestScopedExceptionFilter telemetry', () => {
  afterEach(() => {
    setActiveTelemetryRuntime(undefined);
  });

  function runtimeStub(
    reportUnexpectedError: TelemetryRuntime['reportUnexpectedError'] = vi.fn(),
  ): TelemetryRuntime {
    return {
      reportUnexpectedError,
      traceDatabaseOperation: async (_operation, work) => work(() => undefined),
    };
  }

  it('reports sanitized public demo 5xx once and preserves response and headers', () => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const harness = filterHarness();
    Object.assign(harness.request, {
      method: 'POST',
      path: '/demo-requests',
      route: { path: '/demo-requests' },
    });
    const pgError = Object.assign(new Error('deadlock raw details'), { code: '40P01' });
    harness.catch(pgError);
    expect(harness.response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(harness.response.status).toHaveBeenCalledWith(503);
    expect(harness.replies[0]?.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(spy).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledWith({
      route: '/demo-requests',
      method: 'POST',
      status: 503,
      errorCategory: 'demo_request_unexpected',
      errorCode: 'SERVICE_UNAVAILABLE',
      errorName: 'PostgresError',
      pgCode: '40P01',
    });
  });

  it('translates transient pool/database errors on non-demo routes to 503', () => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const harness = filterHarness();
    Object.assign(harness.request, {
      method: 'GET',
      path: '/admin/applications',
      route: { path: '/admin/applications' },
    });
    const pgError = Object.assign(new Error('pool exhausted'), { code: '53300' });
    harness.catch(pgError);
    expect(harness.replies).toHaveLength(1);
    expect(harness.replies[0]?.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(harness.replies[0]?.body).toEqual({
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Service temporarily unavailable',
    });
    expect(harness.response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(spy).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledWith({
      route: '/admin/applications',
      method: 'GET',
      status: 503,
      errorCategory: 'database_unavailable',
      errorCode: 'SERVICE_UNAVAILABLE',
      errorName: 'PostgresError',
      pgCode: '53300',
    });
  });

  it.each(['57014', '55P03', '08006', 'ETIMEDOUT', 'CONNECT_TIMEOUT', 'ECONNREFUSED', 'ECONNRESET'])(
    'maps transient error code %s to 503',
    (code) => {
      const harness = filterHarness();
      Object.assign(harness.request, {
        method: 'GET',
        path: '/members',
        route: { path: '/members' },
      });
      harness.catch(Object.assign(new Error('transient failure'), { code }));
      expect(harness.replies).toHaveLength(1);
      expect(harness.replies[0]?.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    },
  );

  it('does not report delegated plain 4xx http-error objects and matches Nest status on status-only objects', () => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const harness4xx = filterHarness();
    Object.assign(harness4xx.request, {
      method: 'POST',
      path: '/members',
      route: { path: '/members' },
    });
    harness4xx.catch({ statusCode: 413, message: 'Payload Too Large' });
    expect(harness4xx.replies[0]?.status).toBe(413);
    expect(spy).not.toHaveBeenCalled();

    const harnessStatusOnly = filterHarness();
    Object.assign(harnessStatusOnly.request, {
      method: 'POST',
      path: '/members',
      route: { path: '/members' },
    });
    harnessStatusOnly.catch({ status: 503, message: 'Unavailable' });
    expect(harnessStatusOnly.replies[0]?.status).toBe(500);
    expect(spy).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledWith({
      route: '/members',
      method: 'POST',
      status: 500,
      errorCategory: 'unhandled_unexpected',
      errorName: 'UnknownError',
    });
  });
});
