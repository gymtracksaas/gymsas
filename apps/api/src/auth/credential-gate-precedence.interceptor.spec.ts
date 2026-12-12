import { BadRequestException, ConflictException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, throwError, of } from 'rxjs';

import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { CredentialGatePrecedenceInterceptor } from './credential-gate-precedence.interceptor.js';
import { CREDENTIAL_GATE_IN_TRANSACTION } from './credential-gate.decorator.js';
import type { CredentialGateService } from './credential-gate.service.js';

function contextFor(handler: () => void, user: unknown = { id: 'user-1' }) {
  return {
    getHandler: () => handler,
    getClass: () => class Controller {},
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as never;
}

function marked() {
  const handler = () => undefined;
  Reflect.defineMetadata(CREDENTIAL_GATE_IN_TRANSACTION, true, handler);
  return handler;
}

function interceptor(evaluate: CredentialGateService['evaluate']) {
  return new CredentialGatePrecedenceInterceptor({ evaluate } as CredentialGateService, new Reflector());
}

describe('credential gate precedence for in-transaction routes', () => {
  it('answers a gate denial instead of malformed input', async () => {
    const evaluate = vi.fn(async () => ({ kind: 'deny', status: 403, code: 'PASSWORD_CHANGE_REQUIRED' }) as const);
    const result = lastValueFrom(interceptor(evaluate).intercept(contextFor(marked()), {
      handle: () => throwError(() => new CustomerDomainError('VALIDATION_ERROR')),
    }));
    await expect(result).rejects.toMatchObject({ status: 403, response: { code: 'PASSWORD_CHANGE_REQUIRED' } });
    expect(evaluate).toHaveBeenCalledOnce();
  });

  it('answers 503 when the gate cannot be read for malformed input', async () => {
    const evaluate = vi.fn(async () => { throw new Error('database down'); });
    const result = lastValueFrom(interceptor(evaluate).intercept(contextFor(marked()), {
      handle: () => throwError(() => new BadRequestException()),
    }));
    await expect(result).rejects.toMatchObject({ status: 503, response: { code: 'CREDENTIAL_STATUS_UNAVAILABLE' } });
  });

  it('keeps the validation error for an allowed identity', async () => {
    const error = new CustomerDomainError('VALIDATION_ERROR');
    const evaluate = vi.fn(async () => ({ kind: 'allow' }) as const);
    const result = lastValueFrom(interceptor(evaluate).intercept(contextFor(marked()), {
      handle: () => throwError(() => error),
    }));
    await expect(result).rejects.toBe(error);
  });

  it('never re-reads the gate for success or post-gate business errors', async () => {
    const evaluate = vi.fn();
    const handler = marked();
    await expect(lastValueFrom(interceptor(evaluate).intercept(contextFor(handler), { handle: () => of('ok') }))).resolves.toBe('ok');
    const conflict = new ConflictException();
    await expect(lastValueFrom(interceptor(evaluate).intercept(contextFor(handler), {
      handle: () => throwError(() => conflict),
    }))).rejects.toBe(conflict);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('ignores routes the guard already gated', async () => {
    const evaluate = vi.fn();
    const error = new BadRequestException();
    await expect(lastValueFrom(interceptor(evaluate).intercept(contextFor(() => undefined), {
      handle: () => throwError(() => error),
    }))).rejects.toBe(error);
    expect(evaluate).not.toHaveBeenCalled();
  });
});
