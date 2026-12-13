import { authenticationFailures } from '../../telemetry/telemetry.request.js';
import { credentialStatusUnavailable } from '../../auth/credential-gate.service.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpException, UnauthorizedException, type ArgumentsHost } from '@nestjs/common';

import { CustomerDomainError } from './customer-domain.error.js';
import { translateCustomerDatabaseError } from './database-errors.js';
import {
  CustomerDomainExceptionFilter,
  setCustomerCacheControl,
} from './customer-domain.filter.js';
import {
  setActiveTelemetryRuntime,
  type TelemetryRuntime,
} from '../../telemetry/telemetry.runtime.js';

function runtimeStub(
  reportUnexpectedError: TelemetryRuntime['reportUnexpectedError'] = vi.fn(),
): TelemetryRuntime {
  return {
    reportUnexpectedError,
    traceDatabaseOperation: async (_operation, work) => work(() => undefined),
  };
}

describe('CustomerDomainExceptionFilter telemetry', () => {
  afterEach(() => {
    setActiveTelemetryRuntime(undefined);
  });

  function harness() {
    const request = { method: 'POST', route: { path: '/members' } };
    const response = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;
    return { request, response, host };
  }

  it('reports unexpected errors on 5xx with sanitized classification', () => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const { response, host } = harness();
    const error = new CustomerDomainError('INTERNAL_ERROR');
    new CustomerDomainExceptionFilter().catch(error, host);
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(response.status).toHaveBeenCalledWith(500);
    expect(spy).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledWith({
      route: '/members',
      method: 'POST',
      status: 500,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'INTERNAL_ERROR',
      errorName: 'CustomerDomainError',
    });
  });

  it('keeps the reason out of the public response', () => {
    const { request, response, host } = harness();
    new CustomerDomainExceptionFilter().catch(new CustomerDomainError('FORBIDDEN', 'site_denied'), host);
    expect(authenticationFailures.get(request)).toBe('site_denied');
    expect(response.json).toHaveBeenCalledWith(new CustomerDomainError('FORBIDDEN').getResponse());
  });

  it('recognizes wrapped gate failures without inferring a cause from any 503', () => {
    const gate = credentialStatusUnavailable();
    const wrapped = new HttpException(gate.getResponse(), gate.getStatus());
    const filter = new CustomerDomainExceptionFilter();
    for (const error of [gate, wrapped, translateCustomerDatabaseError(gate)]) {
      const { request, host } = harness();
      filter.catch(error, host);
      expect(authenticationFailures.get(request)).toBe('credential_gate_unavailable');
    }
    const { request, host } = harness();
    filter.catch(new CustomerDomainError('SERVICE_UNAVAILABLE'), host);
    expect(authenticationFailures.has(request)).toBe(false);
  });

  it('preserves recognized SQLSTATE across pre-translated database errors', () => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const { response, host } = harness();
    const pgError = Object.assign(new Error('raw db failure'), { code: '53300' });
    const translated = translateCustomerDatabaseError(pgError);
    new CustomerDomainExceptionFilter().catch(translated, host);
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(response.status).toHaveBeenCalledWith(503);
    expect(spy).toHaveBeenCalledWith({
      route: '/members',
      method: 'POST',
      status: 503,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'SERVICE_UNAVAILABLE',
      errorName: 'PostgresError',
      pgCode: '53300',
    });
  });

  it('does not report on 4xx', () => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(runtimeStub(spy));
    const { host } = harness();
    new CustomerDomainExceptionFilter().catch(new UnauthorizedException('x'), host);
    expect(spy).not.toHaveBeenCalled();
  });

  it('preserves cache control', () => {
    const response = { setHeader: vi.fn() };
    setCustomerCacheControl(response);
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });
});
