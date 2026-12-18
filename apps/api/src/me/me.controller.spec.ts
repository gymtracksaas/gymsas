import { describe, expect, it, vi } from 'vitest';
import type { ArgumentsHost } from '@nestjs/common';
import { EXCEPTION_FILTERS_METADATA } from '@nestjs/common/constants.js';

import { credentialGateReadDenial, credentialStatusUnavailable } from '../auth/credential-gate.service.js';
import { CustomerDomainExceptionFilter } from '../customer-domain/errors/customer-domain.filter.js';
import { ReadDeadlineExceeded } from '../database/read-budget.js';
import { MeController } from './me.controller.js';

function respond(error: unknown) {
  const response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  const host = { switchToHttp: () => ({ getResponse: () => response }) } as unknown as ArgumentsHost;
  new CustomerDomainExceptionFilter().catch(error, host);
  const [status] = response.status.mock.calls[0] ?? [];
  const [body] = response.json.mock.calls[0] ?? [];
  expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  return { status, body };
}

function databaseError(code: string, message: string) {
  return new Error('Failed query', { cause: Object.assign(new Error(message), { code }) });
}

describe('MeController error mapping', () => {
  it('routes context errors through the customer domain filter', () => {
    const filters: unknown = Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, MeController.prototype.getContext);
    expect(filters).toEqual([CustomerDomainExceptionFilter]);
  });

  it.each([
    databaseError('57014', 'canceling statement due to statement timeout'),
    databaseError('55P03', 'canceling statement due to lock timeout'),
    new ReadDeadlineExceeded(),
  ])('maps a post-gate timeout to 503 SERVICE_UNAVAILABLE', (error) => {
    expect(respond(error)).toMatchObject({ status: 503, body: { code: 'SERVICE_UNAVAILABLE' } });
  });

  it('preserves credential gate responses verbatim', () => {
    expect(respond(credentialStatusUnavailable())).toMatchObject({ status: 503, body: { code: 'CREDENTIAL_STATUS_UNAVAILABLE' } });
    expect(respond(credentialGateReadDenial({ kind: 'deny', status: 403, code: 'PASSWORD_CHANGE_REQUIRED' })))
      .toMatchObject({ status: 403, body: { code: 'PASSWORD_CHANGE_REQUIRED' } });
    expect(respond(credentialGateReadDenial({ kind: 'deny', status: 401, code: 'SESSION_INVALIDATED' })))
      .toMatchObject({ status: 401, body: { code: 'SESSION_INVALIDATED' } });
  });
});
