import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';

import {
  CredentialGateService,
  CREDENTIAL_REVOKED_CODE,
  PASSWORD_CHANGE_EXPIRED_CODE,
  PASSWORD_CHANGE_REQUIRED_CODE,
  SESSION_INVALIDATED_CODE,
  decideGateAccess,
  type CredentialGateRow,
} from './credential-gate.service.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';
import type { SupabaseJwtService } from './supabase-jwt.service.js';
import type { AuthenticatedUser } from './auth-user.js';

const NOW = new Date('2026-10-22T12:00:00.000Z');

function gate(overrides: Partial<CredentialGateRow> = {}): CredentialGateRow {
  return {
    authUserId: 'user-1',
    generation: 1,
    state: 'change_required',
    organizationId: 'org-1',
    operationId: 'operation-1',
    issuedAt: new Date('2026-10-20T12:00:00.000Z'),
    expiresAt: new Date('2026-10-23T12:00:00.000Z'),
    invalidBefore: new Date('2026-10-20T12:00:00.000Z'),
    completedAt: null,
    revokedAt: null,
    mutationId: null,
    mutationKind: null,
    mutationStatus: null,
    mutationGeneration: null,
    ...overrides,
  };
}

describe('the identity-level credential gate decision', () => {
  it('allows an identity with no gate', () => {
    expect(decideGateAccess(null, 0, undefined, NOW)).toEqual({ kind: 'allow' });
  });

  it('denies every uncompleted state and never unlocks an expired gate', () => {
    expect(decideGateAccess(gate(), Math.floor(NOW.getTime() / 1000), 1, NOW)).toEqual({
      kind: 'deny',
      status: 403,
      code: PASSWORD_CHANGE_REQUIRED_CODE,
    });
    expect(
      decideGateAccess(
        gate({ expiresAt: new Date('2026-10-22T11:59:59.000Z') }),
        Math.floor(NOW.getTime() / 1000),
        1,
        NOW,
      ),
    ).toEqual({
      kind: 'deny',
      status: 403,
      code: PASSWORD_CHANGE_EXPIRED_CODE,
    });
    expect(
      decideGateAccess(
        gate({ state: 'revoked', revokedAt: NOW }),
        Math.floor(NOW.getTime() / 1000),
        1,
        NOW,
      ),
    ).toEqual({
      kind: 'deny',
      status: 403,
      code: CREDENTIAL_REVOKED_CODE,
    });
  });

  it('requires a token issued strictly after the completion cutoff', () => {
    const completed = gate({
      state: 'completed',
      completedAt: NOW,
      invalidBefore: NOW,
    });
    const cutoff = Math.floor(NOW.getTime() / 1000);
    // Same second: refused, because the DB cutoff has milliseconds the JWT
    // cannot express.
    expect(decideGateAccess(completed, cutoff, 1, NOW)).toEqual({
      kind: 'deny',
      status: 401,
      code: SESSION_INVALIDATED_CODE,
    });
    // One second earlier: refused.
    expect(decideGateAccess(completed, cutoff - 1, 1, NOW)).toEqual({
      kind: 'deny',
      status: 401,
      code: SESSION_INVALIDATED_CODE,
    });
    // No iat at all: fail closed.
    expect(decideGateAccess(completed, undefined, 1, NOW)).toEqual({
      kind: 'deny',
      status: 401,
      code: SESSION_INVALIDATED_CODE,
    });
    // Strictly later: allowed.
    expect(decideGateAccess(completed, cutoff + 1, 1, NOW)).toEqual({ kind: 'allow' });
    // A token refreshed after the cutoff with a delayed provider write from an
    // older generation still fails closed after completion.
    expect(decideGateAccess({ ...completed, generation: 2 }, cutoff + 1, 1, NOW)).toEqual({
      kind: 'deny',
      status: 401,
      code: SESSION_INVALIDATED_CODE,
    });
  });
});

function contextFor(request: Record<string, unknown>, exempt = false) {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function handler() {},
    getClass: () => class TestController {},
    __exempt: exempt,
  };
}

function reflector(exempt: boolean): Reflector {
  return {
    getAllAndOverride: () => (exempt ? true : undefined),
  } as unknown as Reflector;
}

function guardWith(options: {
  user?: AuthenticatedUser;
  evaluate?: () => Promise<unknown>;
  exempt?: boolean;
}) {
  const jwt = {
    verify: async () => {
      if (!options.user) throw new Error('invalid token');
      return options.user;
    },
  } as unknown as SupabaseJwtService;
  const gateService = {
    evaluate:
      options.evaluate ??
      (async () => ({ kind: 'allow' })),
  } as unknown as CredentialGateService;
  return new SupabaseJwtGuard(jwt, gateService, reflector(options.exempt === true));
}

function request(authorization: string | undefined): Record<string, unknown> {
  return { headers: authorization === undefined ? {} : { authorization } };
}

function asContext(requestValue: Record<string, unknown>) {
  return contextFor(requestValue) as unknown as Parameters<
    SupabaseJwtGuard['canActivate']
  >[0];
}

describe('the JWT guard credential choke point', () => {
  it('still rejects a missing or invalid token before any gate read', async () => {
    const evaluate = vi.fn();
    const guard = guardWith({ evaluate: evaluate as never });
    await expect(guard.canActivate(asContext(request(undefined)))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('denies a gated identity by default with the safe code', async () => {
    const guard = guardWith({
      user: { id: 'user-1' },
      evaluate: async () => ({
        kind: 'deny',
        status: 403,
        code: PASSWORD_CHANGE_REQUIRED_CODE,
      }),
    });
    const error = await guard
      .canActivate(asContext(request('Bearer token')))
      .catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      statusCode: 403,
      code: PASSWORD_CHANGE_REQUIRED_CODE,
    });
  });

  it('answers 401 when the completion cutoff invalidates the token', async () => {
    const guard = guardWith({
      user: { id: 'user-1' },
      evaluate: async () => ({
        kind: 'deny',
        status: 401,
        code: SESSION_INVALIDATED_CODE,
      }),
    });
    await expect(
      guard.canActivate(asContext(request('Bearer token'))),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('lets only an explicitly exempt route through while the gate is set', async () => {
    const evaluate = vi.fn(async () => ({
      kind: 'deny' as const,
      status: 403 as const,
      code: PASSWORD_CHANGE_REQUIRED_CODE,
    }));
    const guard = guardWith({
      user: { id: 'user-1' },
      evaluate: evaluate as never,
      exempt: true,
    });
    await expect(guard.canActivate(asContext(request('Bearer token')))).resolves.toBe(true);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when the gate cannot be read', async () => {
    const guard = guardWith({
      user: { id: 'user-1' },
      evaluate: async () => {
        throw new Error('database down');
      },
    });
    await expect(
      guard.canActivate(asContext(request('Bearer token'))),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
