import { authenticationFailures } from '../telemetry/telemetry.request.js';
import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';

import {
  ReadDeadlineExceeded,
  ReadRequestCancelled,
} from '../database/read-budget.js';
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
import type { DatabaseService } from '../database/database.service.js';
import { CREDENTIAL_GATE_EXEMPT, CREDENTIAL_GATE_IN_SERVICE } from './credential-gate.decorator.js';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

const NOW = new Date('2026-10-22T12:00:00.000Z');

function queryRow(overrides: Record<string, unknown> = {}) {
  return {
    authUserId: 'user-1',
    generation: 1,
    state: 'change_required',
    organizationId: 'org-1',
    operationId: 'operation-1',
    staffOperationId: null,
    issuedAt: new Date('2026-10-20T12:00:00.000Z'),
    expiresAt: new Date('2026-10-23T12:00:00.000Z'),
    invalidBefore: new Date('2026-10-20T12:00:00.000Z'),
    completedAt: null,
    revokedAt: null,
    mutationId: null,
    mutationKind: null,
    mutationStatus: null,
    mutationGeneration: null,
    allowed: true,
    organizationStatus: null,
    ...overrides,
  };
}

type Binder = (tx: unknown, binding: { authUserId: string; statementTimeoutMs?: number; lockTimeoutMs?: number }) => Promise<void>;

function serviceWithRows(rows: unknown[]) {
  const execute = vi.fn(async (_query?: unknown) => rows);
  const tx = { execute };
  const withIdentity = vi.fn(async (
    id: string,
    work: (tx: unknown) => unknown,
    _isolation?: unknown,
    _budget?: unknown,
    _lane?: unknown,
    bind?: Binder,
  ) => {
    if (bind) await bind(tx, { authUserId: id });
    return work(tx);
  });
  const database = { withIdentity } as unknown as DatabaseService;
  return { service: new CredentialGateService(database), execute, tx, withIdentity };
}

function queryText(query: unknown): string {
  const chunks = (query as { queryChunks?: unknown[] }).queryChunks ?? [];
  return chunks.map((chunk) => {
    if (chunk === null || typeof chunk !== 'object' || !('value' in chunk)) return '';
    const { value } = chunk;
    return Array.isArray(value) ? value.join('') : '';
  }).join('');
}

describe('withAllowedIdentityRead', () => {
  const user = { id: 'user-1', credentialGeneration: 1, issuedAt: Math.floor(NOW.getTime() / 1000) + 1 };

  it('runs the live gate before invoking work with the same transaction', async () => {
    const { service, tx, execute, withIdentity } = serviceWithRows([queryRow({ authUserId: null })]);
    const work = vi.fn(async (identityTx) => {
      expect(identityTx).toBe(tx);
      expect(execute).toHaveBeenCalledOnce();
      return 'result';
    });
    await expect(service.withAllowedIdentityRead(user, work)).resolves.toBe('result');
    expect(withIdentity).toHaveBeenCalledExactlyOnceWith(
      user.id, expect.any(Function), undefined, undefined, 'light', expect.any(Function),
    );
    expect(work).toHaveBeenCalledOnce();
  });

  it('binds identity and reads the gate in one bootstrap statement', async () => {
    const { service, execute } = serviceWithRows([queryRow({ authUserId: null })]);
    await expect(service.withAllowedIdentityRead(user, async () => 'result')).resolves.toBe('result');
    expect(execute).toHaveBeenCalledOnce();
    expect(queryText(execute.mock.calls[0]?.[0])).toContain('private.bootstrap_session_read(');
  });

  it('falls back to the standalone gate query when the binder is not used', async () => {
    const execute = vi.fn(async (_query?: unknown) => [queryRow({ authUserId: null })]);
    const tx = { execute };
    const withIdentity = vi.fn(async (_id: string, work: (tx: unknown) => unknown) => work(tx));
    const service = new CredentialGateService({ withIdentity } as unknown as DatabaseService);
    await expect(service.withAllowedIdentityRead(user, async () => 'result')).resolves.toBe('result');
    expect(execute).toHaveBeenCalledOnce();
    expect(queryText(execute.mock.calls[0]?.[0])).toContain('LEFT JOIN private.credential_gates g');
  });

  it('forwards budget timeouts and the heavy lane to the bootstrap binder', async () => {
    const { service, withIdentity } = serviceWithRows([queryRow({ authUserId: null })]);
    const budget = {
      acquisitionTimeoutMs: 1_000, statementTimeoutMs: 2_000, lockTimeoutMs: 500,
      signal: new AbortController().signal,
    };
    await service.withAllowedIdentityRead(user, async () => 'result', budget, undefined, 'heavy');
    expect(withIdentity).toHaveBeenCalledExactlyOnceWith(
      user.id, expect.any(Function), undefined, { ...budget, lane: 'heavy' }, 'heavy', expect.any(Function),
    );
  });

  it.each([
    [queryRow({ expiresAt: new Date('2100-01-01') }), 403, PASSWORD_CHANGE_REQUIRED_CODE],
    [queryRow({ expiresAt: new Date('2000-01-01') }), 403, PASSWORD_CHANGE_EXPIRED_CODE],
    [queryRow({ state: 'revoked' }), 403, CREDENTIAL_REVOKED_CODE],
    [queryRow({ state: 'completed', generation: 2 }), 401, SESSION_INVALIDATED_CODE],
    [queryRow({ state: 'completed', invalidBefore: new Date(NOW.getTime() + 1000) }), 401, SESSION_INVALIDATED_CODE],
    [queryRow({ state: 'completed', organizationStatus: 'provisioning' }), 403, 'ORGANIZATION_SETUP_REQUIRED'],
  ] as const)('denies before invoking work (%s)', async (row, status, code) => {
    const { service, withIdentity, execute } = serviceWithRows([row]);
    const work = vi.fn();
    await expect(service.withAllowedIdentityRead(user, work)).rejects.toMatchObject({
      status,
      response: { code },
    });
    expect(withIdentity).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    expect(work).not.toHaveBeenCalled();
  });

  it.each(['withIdentity', 'execute'] as const)('maps %s failure to an unavailable gate', async (stage) => {
    const gate = serviceWithRows([]);
    gate[stage].mockRejectedValueOnce(new Error('internal database failure'));
    const work = vi.fn();
    await expect(gate.service.withAllowedIdentityRead(user, work)).rejects.toMatchObject({
      status: 503,
      response: { code: 'CREDENTIAL_STATUS_UNAVAILABLE' },
    });
    expect(work).not.toHaveBeenCalled();
  });

  it('preserves read failure telemetry categories while staying fail-closed 503', async () => {
    const cases: Array<[Error, string]> = [
      [new ReadRequestCancelled(), 'read_cancelled'],
      [new ReadDeadlineExceeded(), 'read_deadline_exceeded'],
      [Object.assign(new Error('pool timeout'), { code: 'ETIMEDOUT' }), 'read_timeout'],
      [Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }), 'read_timeout'],
    ];
    for (const [failure, expectedCategory] of cases) {
      const gate = serviceWithRows([]);
      gate.withIdentity.mockRejectedValueOnce(failure);
      await expect(gate.service.withAllowedIdentityRead(user, vi.fn())).rejects.toMatchObject({
        status: 503,
        failureCategory: expectedCategory,
        response: { code: 'CREDENTIAL_STATUS_UNAVAILABLE' },
      });
    }
  });

  it('preserves errors from authorized business work', async () => {
    const { service } = serviceWithRows([queryRow({ authUserId: null })]);
    const error = new Error('business failure');
    await expect(service.withAllowedIdentityRead(user, async () => { throw error; })).rejects.toBe(error);
  });
});

describe('the live session check', () => {
  const user = {
    id: 'user-1', sessionId: '00000000-0000-4000-8000-000000000001', credentialGeneration: 1,
    issuedAt: Math.floor(NOW.getTime() / 1000) + 1,
  };

  it('sends the verified session in the existing bootstrap statement', async () => {
    const { service, execute } = serviceWithRows([queryRow({ authUserId: null, sessionActive: true })]);
    await expect(service.withAllowedIdentityRead(user, async () => 'result')).resolves.toBe('result');
    expect(execute).toHaveBeenCalledOnce();
    expect(new PgDialect().sqlToQuery(execute.mock.calls[0]?.[0] as SQL).params).toEqual([user.id, user.sessionId, null, null]);
  });

  it.each([false, null, undefined])('denies an inactive session (%s) before work', async (sessionActive) => {
    const { service } = serviceWithRows([queryRow({ authUserId: null, sessionActive })]);
    const work = vi.fn();
    await expect(service.withAllowedIdentityRead(user, work)).rejects.toMatchObject({
      status: 401, response: { code: SESSION_INVALIDATED_CODE },
    });
    await expect(service.evaluate(user)).resolves.toEqual({ kind: 'deny', status: 401, code: SESSION_INVALIDATED_CODE });
    expect(work).not.toHaveBeenCalled();
  });

  it.each([[[{ active: true }], true], [[{ active: false }], false], [[], false]] as const)(
    'reads the session alone for an exempt route (%j)', async (rows, active) => {
      const { service, execute } = serviceWithRows([...rows]);
      await expect(service.isSessionActive(user)).resolves.toBe(active);
      expect(execute).toHaveBeenCalledOnce();
    });
});

describe('withAllowedIdentityWrite', () => {
  const user = { id: 'user-1', credentialGeneration: 1, issuedAt: Math.floor(NOW.getTime() / 1000) + 1 };

  function writeServiceWithRows(rows: unknown[]) {
    const execute = vi.fn(async () => rows);
    const tx = { execute };
    const withIdentityWrite = vi.fn(async (_id: string, work: (tx: unknown) => unknown) => work(tx));
    const withIdentity = vi.fn();
    const database = { withIdentity, withIdentityWrite } as unknown as DatabaseService;
    return { service: new CredentialGateService(database), execute, tx, withIdentity, withIdentityWrite };
  }

  it('evaluates the gate inside the single write transaction before business work', async () => {
    const { service, tx, execute, withIdentity, withIdentityWrite } = writeServiceWithRows([queryRow({ authUserId: null })]);
    const work = vi.fn(async (writeTx) => {
      expect(writeTx).toBe(tx);
      expect(execute).toHaveBeenCalledOnce();
      return 'written';
    });
    await expect(service.withAllowedIdentityWrite(user, work)).resolves.toBe('written');
    expect(withIdentityWrite).toHaveBeenCalledExactlyOnceWith(user.id, expect.any(Function), expect.any(Function));
    expect(withIdentity).not.toHaveBeenCalled();
  });

  it('binds the write identity and reads the gate in one bootstrap statement without timeouts', async () => {
    const execute = vi.fn(async (_query?: unknown) => [queryRow({ authUserId: null })]);
    const tx = { execute };
    const withIdentityWrite = vi.fn(async (id: string, work: (tx: unknown) => unknown, bind?: Binder) => {
      if (bind) await bind(tx, { authUserId: id });
      return work(tx);
    });
    const service = new CredentialGateService({ withIdentityWrite } as unknown as DatabaseService);
    await expect(service.withAllowedIdentityWrite(user, async () => 'written')).resolves.toBe('written');
    expect(execute).toHaveBeenCalledOnce();
    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]?.[0] as SQL);
    expect(query.sql).toContain('private.bootstrap_session_read(');
    expect(query.params).toEqual([user.id, null, null, null]);
  });

  it('denies a bootstrapped write gate before business work', async () => {
    const execute = vi.fn(async (_query?: unknown) => [queryRow({ state: 'revoked' })]);
    const withIdentityWrite = vi.fn(async (id: string, work: (tx: unknown) => unknown, bind?: Binder) => {
      if (bind) await bind({ execute }, { authUserId: id });
      return work({ execute });
    });
    const service = new CredentialGateService({ withIdentityWrite } as unknown as DatabaseService);
    const work = vi.fn();
    await expect(service.withAllowedIdentityWrite(user, work)).rejects.toMatchObject({
      status: 403,
      response: { code: CREDENTIAL_REVOKED_CODE },
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(work).not.toHaveBeenCalled();
  });

  it('denies before business work and keeps the safe code', async () => {
    const { service } = writeServiceWithRows([queryRow({ state: 'revoked' })]);
    const work = vi.fn();
    await expect(service.withAllowedIdentityWrite(user, work)).rejects.toMatchObject({
      status: 403,
      response: { code: CREDENTIAL_REVOKED_CODE },
    });
    expect(work).not.toHaveBeenCalled();
  });

  it.each(['withIdentityWrite', 'execute'] as const)('maps %s failure before the gate to 503', async (stage) => {
    const gate = writeServiceWithRows([]);
    gate[stage].mockRejectedValueOnce(new Error('pool exhausted'));
    const work = vi.fn();
    await expect(gate.service.withAllowedIdentityWrite(user, work)).rejects.toMatchObject({
      status: 503,
      response: { code: 'CREDENTIAL_STATUS_UNAVAILABLE' },
    });
    expect(work).not.toHaveBeenCalled();
  });

  it('preserves business errors raised after an allowed gate', async () => {
    const { service } = writeServiceWithRows([queryRow({ authUserId: null })]);
    const error = new Error('conflict');
    await expect(service.withAllowedIdentityWrite(user, async () => { throw error; })).rejects.toBe(error);
  });
});

describe('live provisioning business access', () => {
  it.each([false, true])(
    'uses the live database business gate after credential completion: %s',
    async (allowed) => {
      const { service, execute } = serviceWithRows([
        queryRow({
          state: 'completed',
          completedAt: NOW,
          invalidBefore: NOW,
          allowed,
          organizationStatus: null,
        }),
      ]);
      expect(
        await service.evaluate({
          id: 'user-1',
          credentialGeneration: 1,
          issuedAt: Math.floor(NOW.getTime() / 1000) + 1,
        }),
      ).toEqual(
        allowed
          ? { kind: 'allow' }
          : { kind: 'deny', status: 403, code: 'ORGANIZATION_SETUP_REQUIRED' },
      );
      expect(execute).toHaveBeenCalledOnce();
    },
  );

  it('invalidates a completed generation at the cutoff when the query returns timestamp strings', async () => {
    const { service, execute } = serviceWithRows([
      queryRow({
        state: 'completed',
        completedAt: NOW.toISOString(),
        invalidBefore: NOW.toISOString(),
      }),
    ]);
    expect(
      await service.evaluate({
        id: 'user-1',
        credentialGeneration: 1,
        issuedAt: Math.floor(NOW.getTime() / 1000),
      }),
    ).toEqual({ kind: 'deny', status: 401, code: SESSION_INVALIDATED_CODE });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('denies provisioning even if the older business predicate allows it', async () => {
    const { service } = serviceWithRows([
      queryRow({ authUserId: null, organizationStatus: 'provisioning' }),
    ]);
    expect(await service.evaluate({ id: 'user-1' })).toEqual({
      kind: 'deny',
      status: 403,
      code: 'ORGANIZATION_SETUP_REQUIRED',
    });
  });

  it('denies a revoked gate in the same single query', async () => {
    const { service, execute } = serviceWithRows([
      queryRow({ state: 'revoked', revokedAt: NOW }),
    ]);
    expect(await service.evaluate({ id: 'user-1' })).toEqual({
      kind: 'deny',
      status: 403,
      code: CREDENTIAL_REVOKED_CODE,
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('propagates a missing lifecycle helper so the guard fails closed', async () => {
    const database = {
      withIdentity: async (_id: string, work: (tx: unknown) => unknown) =>
        work({
          execute: async () => {
            throw new Error('function does not exist');
          },
        }),
    } as unknown as DatabaseService;
    const failing = new CredentialGateService(database);
    const guard = guardWith({
      user: { id: 'legacy-user' },
      evaluate: () => failing.evaluate({ id: 'legacy-user' }),
    });
    await expect(
      guard.canActivate(asContext(request('Bearer valid'))),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('fails closed when the business gate projection is absent', async () => {
    const { service } = serviceWithRows([]);
    expect(await service.evaluate({ id: 'legacy-user' })).toEqual({
      kind: 'deny',
      status: 403,
      code: 'ORGANIZATION_SETUP_REQUIRED',
    });
  });
});

function gate(overrides: Partial<CredentialGateRow> = {}): CredentialGateRow {
  return {
    authUserId: 'user-1',
    generation: 1,
    state: 'change_required',
    organizationId: 'org-1',
    operationId: 'operation-1',
    staffOperationId: null,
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
    expect(decideGateAccess(null, 0, undefined, NOW)).toEqual({
      kind: 'allow',
    });
  });

  it('denies every uncompleted state and never unlocks an expired gate', () => {
    expect(
      decideGateAccess(gate(), Math.floor(NOW.getTime() / 1000), 1, NOW),
    ).toEqual({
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
    expect(decideGateAccess(completed, cutoff + 1, 1, NOW)).toEqual({
      kind: 'allow',
    });
    // A token refreshed after the cutoff with a delayed provider write from an
    // older generation still fails closed after completion.
    expect(
      decideGateAccess({ ...completed, generation: 2 }, cutoff + 1, 1, NOW),
    ).toEqual({
      kind: 'deny',
      status: 401,
      code: SESSION_INVALIDATED_CODE,
    });
  });
});

function contextFor(request: Record<string, unknown>) {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function handler() {},
    getClass: () => class TestController {},
  };
}

type RouteGate = 'guard' | 'exempt' | 'service';

function reflector(route: RouteGate): Reflector {
  return {
    getAllAndOverride: (key: string) => {
      if (key === CREDENTIAL_GATE_EXEMPT && route !== 'guard') return true;
      return key === CREDENTIAL_GATE_IN_SERVICE && route === 'service' ? true : undefined;
    },
  } as unknown as Reflector;
}

function guardWith(options: {
  user?: AuthenticatedUser;
  evaluate?: () => Promise<unknown>;
  isSessionActive?: () => Promise<boolean>;
  route?: RouteGate;
}) {
  const jwt = {
    verify: async () => {
      if (!options.user) throw new Error('invalid token');
      return options.user;
    },
  } as unknown as SupabaseJwtService;
  const gateService = {
    evaluate: options.evaluate ?? (async () => ({ kind: 'allow' })),
    isSessionActive: options.isSessionActive ?? (async () => true),
  } as unknown as CredentialGateService;
  return new SupabaseJwtGuard(
    jwt,
    gateService,
    reflector(options.route ?? 'guard'),
  );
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
    await expect(
      guard.canActivate(asContext(request(undefined))),
    ).rejects.toBeInstanceOf(UnauthorizedException);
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
    const req = request('Bearer token');
    const error = await guard
      .canActivate(asContext(req))
      .catch((value: unknown) => value);
    expect(authenticationFailures.get(req)).toBe('credential_gate_denied');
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
    const isSessionActive = vi.fn(async () => true);
    const guard = guardWith({
      user: { id: 'user-1' },
      evaluate: evaluate as never,
      isSessionActive,
      route: 'exempt',
    });
    await expect(
      guard.canActivate(asContext(request('Bearer token'))),
    ).resolves.toBe(true);
    expect(evaluate).not.toHaveBeenCalled();
    expect(isSessionActive).toHaveBeenCalledOnce();
  });

  it('answers 401 on an exempt route when the session has expired', async () => {
    const guard = guardWith({ user: { id: 'user-1' }, isSessionActive: async () => false, route: 'exempt' });
    const req = request('Bearer token');
    await expect(guard.canActivate(asContext(req))).rejects.toMatchObject({
      status: 401, response: { code: SESSION_INVALIDATED_CODE },
    });
    expect(authenticationFailures.get(req)).toBe('credential_gate_denied');
  });

  it('answers 503 on an exempt route when the session cannot be read', async () => {
    const guard = guardWith({
      user: { id: 'user-1' }, route: 'exempt',
      isSessionActive: async () => { throw new Error('database down'); },
    });
    await expect(guard.canActivate(asContext(request('Bearer token')))).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('adds no guard database call when the service checks the gate and session', async () => {
    const evaluate = vi.fn();
    const isSessionActive = vi.fn();
    const guard = guardWith({ user: { id: 'user-1' }, evaluate, isSessionActive, route: 'service' });
    await expect(guard.canActivate(asContext(request('Bearer token')))).resolves.toBe(true);
    expect(evaluate).not.toHaveBeenCalled();
    expect(isSessionActive).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when the gate cannot be read', async () => {
    const guard = guardWith({
      user: { id: 'user-1' },
      evaluate: async () => {
        throw new Error('database down');
      },
    });
    const req = request('Bearer token');
    await expect(guard.canActivate(asContext(req))).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(authenticationFailures.get(req)).toBe('credential_gate_unavailable');
  });
});
