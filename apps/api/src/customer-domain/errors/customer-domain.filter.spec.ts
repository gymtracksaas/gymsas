import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException, type ArgumentsHost } from '@nestjs/common';

import { CustomerDomainError } from './customer-domain.error.js';
import {
  CustomerDomainExceptionFilter,
  setCustomerCacheControl,
} from './customer-domain.filter.js';
import { setActiveTelemetryRuntime } from '../../telemetry/telemetry.runtime.js';

describe('CustomerDomainExceptionFilter telemetry', () => {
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

  it('reports unexpected errors on 5xx', () => {
    const runtime = { reportUnexpectedError: vi.fn() };
    setActiveTelemetryRuntime(runtime as never);
    const { response, host } = harness();
    const error = new CustomerDomainError('INTERNAL_ERROR');
    new CustomerDomainExceptionFilter().catch(error, host);
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(response.status).toHaveBeenCalledWith(500);
    expect(runtime.reportUnexpectedError).toHaveBeenCalledOnce();
    expect(runtime.reportUnexpectedError).toHaveBeenCalledWith({
      route: '/members',
      method: 'POST',
      status: 500,
      errorCategory: 'customer_domain_unexpected',
      errorCode: 'INTERNAL_ERROR',
    });
    setActiveTelemetryRuntime(undefined);
  });

  it('does not report on 4xx', () => {
    const runtime = { reportUnexpectedError: vi.fn() };
    setActiveTelemetryRuntime(runtime as never);
    const { host } = harness();
    new CustomerDomainExceptionFilter().catch(new UnauthorizedException('x'), host);
    expect(runtime.reportUnexpectedError).not.toHaveBeenCalled();
    setActiveTelemetryRuntime(undefined as never);
  });

  it('preserves cache control', () => {
    const response = { setHeader: vi.fn() };
    setCustomerCacheControl(response);
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });
});