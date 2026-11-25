import { ForbiddenException, HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { setActiveTelemetryRuntime } from '../telemetry/telemetry.runtime.js';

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

describe('DemoRequestScopedExceptionFilter telemetry', () => {
  it('preserves 5xx path without weakening responses', () => {
    const runtime = { reportUnexpectedError: vi.fn() };
    setActiveTelemetryRuntime(runtime as never);
    const harness = filterHarness();
    Object.assign(harness.request, { method: 'POST', path: '/demo-requests' });
    harness.catch(new Error('boom'));
    expect(harness.response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    setActiveTelemetryRuntime(undefined as never);
  });
});
