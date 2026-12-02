import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  isRequestErrorReported,
  setActiveTelemetryRuntime,
  type TelemetryRuntime,
} from './telemetry.runtime.js';
import {
  attachSanitizedErrorMetadata,
  classifyUnexpectedException,
  reportFilterUnexpectedError,
} from './telemetry.errors.js';

function runtimeStub(
  reportUnexpectedError: TelemetryRuntime['reportUnexpectedError'] = vi.fn(),
): TelemetryRuntime {
  return {
    reportUnexpectedError,
    traceDatabaseOperation: async (_operation, work) => work(() => undefined),
  };
}

describe('reportFilterUnexpectedError', () => {
  afterEach(() => {
    setActiveTelemetryRuntime(undefined);
  });

  it.each([400, 401, 403, 404, 409, 429])('skips %d', (status) => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const request = { method: 'GET', route: { path: '/x' } };
    reportFilterUnexpectedError({
      request,
      status,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'INTERNAL_ERROR',
    });
    expect(spy).not.toHaveBeenCalled();
    expect(isRequestErrorReported(request)).toBe(false);
  });

  it.each([500, 503])('emits once for %d and marks request reported', (status) => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const request = { method: 'GET', route: { path: '/x' } };
    reportFilterUnexpectedError({
      request,
      status,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'INTERNAL_ERROR',
      exception: new Error('raw message'),
    });
    expect(spy).toHaveBeenCalledOnce();
    expect(isRequestErrorReported(request)).toBe(true);
  });

  it('deduplicates repeated calls for the same request', () => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const request = { method: 'GET', route: { path: '/x' } };
    reportFilterUnexpectedError({
      request,
      status: 500,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'INTERNAL_ERROR',
    });
    reportFilterUnexpectedError({
      request,
      status: 500,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'INTERNAL_ERROR',
    });
    expect(spy).toHaveBeenCalledOnce();
  });

  it('does not mark request reported when runtime is absent or throws', () => {
    const absentRequest = { method: 'GET', route: { path: '/x' } };
    reportFilterUnexpectedError({
      request: absentRequest,
      status: 500,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'INTERNAL_ERROR',
    });
    expect(isRequestErrorReported(absentRequest)).toBe(false);

    const throwingRequest = { method: 'GET', route: { path: '/x' } };
    setActiveTelemetryRuntime(
      runtimeStub(() => {
        throw new Error('boom');
      }),
    );
    expect(() =>
      reportFilterUnexpectedError({
        request: throwingRequest,
        status: 500,
        errorCategory: 'customer_domain_unexpected',
        errorCode: 'INTERNAL_ERROR',
      }),
    ).not.toThrow();
    expect(isRequestErrorReported(throwingRequest)).toBe(false);
  });

  it('emits only allowlisted fields and strips unallowlisted error codes', () => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const pgError = Object.assign(new Error('sensitive sql'), { code: '53300' });
    const request = { method: 'POST', baseUrl: '/v1', route: { path: '/members' } };
    reportFilterUnexpectedError({
      request,
      status: 503,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'SERVICE_UNAVAILABLE',
      exception: pgError,
    });
    expect(spy).toHaveBeenCalledWith({
      route: '/v1/members',
      method: 'POST',
      status: 503,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'SERVICE_UNAVAILABLE',
      errorName: 'PostgresError',
      pgCode: '53300',
    });

    const spy2 = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy2));
    reportFilterUnexpectedError({
      request: { method: 'GET', route: { path: '/y' } },
      status: 500,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'UNEXPECTED_ARBITRARY_SECRET',
      exception: new TypeError('secret'),
    });
    expect(spy2).toHaveBeenCalledWith({
      route: '/y',
      method: 'GET',
      status: 500,
      errorCategory: 'customer_domain_unexpected',
      errorName: 'TypeError',
    });
  });

  it('classifies nested PG causes and ignores non-SQLSTATE codes', () => {
    const nested = new Error('wrapper', {
      cause: Object.assign(new Error('pg'), { code: '40P01' }),
    });
    expect(classifyUnexpectedException(nested)).toEqual({
      errorName: 'PostgresError',
      pgCode: '40P01',
    });

    const bogus = Object.assign(new Error('custom'), { code: 'not-a-sqlstate' });
    expect(classifyUnexpectedException(bogus)).toEqual({
      errorName: 'Error',
    });
  });

  it('classifies the first recognized code in aggregate order', () => {
    const aggregate = new AggregateError(
      [null, { code: '40P01' }, { code: '23505' }],
      'aggregate',
    );

    expect(classifyUnexpectedException(aggregate)).toEqual({
      errorName: 'PostgresError',
      pgCode: '40P01',
    });
  });

  it('fails open when attachSanitizedErrorMetadata inspects a throwing getter', () => {
    const hostile = new Error('db failure');
    Object.defineProperty(hostile, 'cause', {
      get() {
        throw new Error('hostile getter');
      },
    });
    const target = new Error('translated');
    expect(() => attachSanitizedErrorMetadata(target, hostile)).not.toThrow();
  });
});
