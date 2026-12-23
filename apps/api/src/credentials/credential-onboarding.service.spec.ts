import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { CredentialGateRow } from '../auth/credential-gate.service.js';
import { CredentialOnboardingService } from './credential-onboarding.service.js';
import { CredentialIssuanceService } from './credential-issuance.service.js';

const OWNER_ID = '00000000-0000-4000-8000-000000000079';
const STAFF_ID = '00000000-0000-4000-8000-000000000074';
const ADMIN_ID = '00000000-0000-4000-8000-000000000078';
const OPERATION_ID = '00000000-0000-4000-8000-000000000077';
const MUTATION_ID = '00000000-0000-4000-8000-000000000076';

function gate(overrides: Partial<CredentialGateRow> = {}): CredentialGateRow {
  return {
    authUserId: OWNER_ID,
    generation: 2,
    state: 'change_required',
    organizationId: '00000000-0000-4000-8000-000000000075',
    operationId: OPERATION_ID,
    staffOperationId: null,
    issuedAt: new Date('2026-10-20T00:00:00.000Z'),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    invalidBefore: new Date('2026-10-20T00:00:00.000Z'),
    completedAt: null,
    revokedAt: null,
    mutationId: null,
    mutationKind: null,
    mutationStatus: null,
    mutationGeneration: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function serializedDatabase(
  state: { gate: CredentialGateRow },
  eligibilityStatuses: string[] = ['eligible'],
) {
  let tail = Promise.resolve();
  const transaction = async <T>(work: (tx: any) => Promise<T>): Promise<T> => {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((done) => { release = done; });
    await previous;
    try {
      const tx = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ gate: state.gate, organizationStatus: null }],
            }),
          }),
        }),
        execute: async () => [{ status: eligibilityStatuses.shift() ?? 'eligible' }],
        update: () => ({
          set: (values: Partial<CredentialGateRow>) => ({
            where: () => {
              const mayClaim = values.mutationStatus !== 'pending' ||
                state.gate.mutationStatus === null || state.gate.mutationStatus === 'rejected';
              const clearingConfirmedMutation = values.mutationId === null && state.gate.mutationStatus === 'auth_updated';
              const mayRecord = !('mutationStatus' in values) ||
                (values.mutationStatus === 'pending' && (state.gate.mutationStatus === null || state.gate.mutationStatus === 'rejected')) ||
                (values.mutationStatus !== null && values.mutationStatus !== 'pending' && state.gate.mutationId !== null) ||
                (state.gate.mutationId === values.mutationId && values.mutationId !== undefined) ||
                clearingConfirmedMutation;
              const eligibleCompletion = values.state !== 'completed' ||
                (state.gate.state === 'change_required' && state.gate.mutationStatus === 'auth_updated');
              const applies = mayClaim && mayRecord && eligibleCompletion;
              if (applies) state.gate = { ...state.gate, ...values };
              const rows = applies ? [{ generation: state.gate.generation, authUserId: state.gate.authUserId, invalidBefore: state.gate.invalidBefore }] : [];
              return Object.assign(Promise.resolve(undefined), { returning: async () => rows });
            },
          }),
        }),
      };
      return await work(tx);
    } finally {
      release();
    }
  };
  return {
    withIdentityWrite: (_id: string, work: (tx: any) => Promise<unknown>) => transaction(work),
    withIdentity: (_id: string, work: (tx: any) => Promise<unknown>) => transaction(work),
  };
}

function owner(): AuthenticatedUser {
  return { id: OWNER_ID, issuedAt: 1_800_000_000, credentialGeneration: 2 };
}

function responseCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('getResponse' in error)) return undefined;
  const response = (error as { getResponse: () => unknown }).getResponse();
  return response && typeof response === 'object' && 'code' in response
    ? String((response as { code: unknown }).code)
    : undefined;
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(responseCode(caught)).toBe(code);
}

describe('CredentialOnboardingService provider mutation ownership', () => {
  it('allows an active non-Owner staff identity through the credential-change eligibility check', async () => {
    const state = { gate: gate({ authUserId: STAFF_ID, operationId: null, staffOperationId: OPERATION_ID }) };
    const authAdmin = {
      setInitialCredential: vi.fn(async () => ({ kind: 'updated' as const })),
      signOutGlobal: vi.fn(async () => ({ kind: 'signed_out' as const })),
    };
    const service = new CredentialOnboardingService(
      serializedDatabase(state) as never,
      { read: vi.fn(async () => ({ ...state.gate })) } as never,
      authAdmin as never,
      { record: vi.fn(async () => {}) } as never,
    );

    const staffResult = await service.changePassword(
      { id: STAFF_ID, issuedAt: 1_800_000_000, credentialGeneration: 2 },
      'access-token',
      { newPassword: 'Staff-new-pass-48!' },
    );
    expect(staffResult).toEqual({
      changed: true,
      sessionValidAfter: Math.floor(state.gate.invalidBefore.getTime() / 1000),
    });
    expect(authAdmin.setInitialCredential).toHaveBeenCalledTimes(1);
    expect(state.gate.state).toBe('completed');
  });

  it('refuses a first password change from a session opened without a password', async () => {
    const state = { gate: gate() };
    const read = vi.fn(async () => ({ ...state.gate }));
    const authAdmin = { setInitialCredential: vi.fn(), findCredentialGeneration: vi.fn() };
    const service = new CredentialOnboardingService(
      serializedDatabase(state) as never,
      { read } as never,
      authAdmin as never,
      { record: vi.fn() } as never,
    );
    const recovered: AuthenticatedUser = { ...owner(), withoutPasswordSignIn: true };

    await expectCode(service.changePassword(recovered, 'access-token', { newPassword: 'Recovered-new-pass-48!' }), 'PASSWORD_SIGN_IN_REQUIRED');
    await expectCode(service.resumePasswordChange(recovered), 'PASSWORD_SIGN_IN_REQUIRED');
    expect(read).not.toHaveBeenCalled();
    expect(authAdmin.setInitialCredential).not.toHaveBeenCalled();
  });

  it('serializes overlapping changes and does not let a losing Auth write overwrite the winner', async () => {
    const state = { gate: gate() };
    const database = serializedDatabase(state);
    const authStarted = deferred<void>();
    const authResult = deferred<{ kind: 'updated' }>();
    const authAdmin = {
      setInitialCredential: vi.fn(() => { authStarted.resolve(); return authResult.promise; }),
      signOutGlobal: vi.fn(async () => ({ kind: 'signed_out' })),
    };
    const service = new CredentialOnboardingService(
      database as never,
      { read: vi.fn(async () => ({ ...state.gate })) } as never,
      authAdmin as never,
      { record: vi.fn(async () => {}) } as never,
    );

    const first = service.changePassword(owner(), 'access-token', { newPassword: 'First-new-pass-48!' });
    await authStarted.promise;
    expect(state.gate.mutationStatus).toBe('pending');
    const second = service.changePassword(owner(), 'access-token', { newPassword: 'Second-new-pass-49!' });
    await expectCode(second, 'CREDENTIAL_RECONCILIATION_REQUIRED');
    expect(authAdmin.setInitialCredential).toHaveBeenCalledTimes(1);

    const issuance = new CredentialIssuanceService(
      {} as never, {} as never, {} as never, {} as never, {} as never,
    );
    Object.assign(issuance, { readOperationContext: vi.fn(async () => ({
      operationId: OPERATION_ID,
      authUserId: OWNER_ID,
      organizationId: state.gate.organizationId,
      organizationStatus: 'active',
      organizationName: 'Gym',
      email: 'owner@example.test',
    })) });
    const adminTx = {
      select: () => ({ from: () => ({ where: () => ({ for: async () => [{ ...state.gate }] }) }) }),
      execute: vi.fn(async () => []),
    };
    await expectCode(
      (issuance as any).claimReissue(adminTx, ADMIN_ID, OPERATION_ID, 2, null),
      'CREDENTIAL_RECONCILIATION_REQUIRED',
    );
    expect(adminTx.execute).not.toHaveBeenCalled();

    authResult.resolve({ kind: 'updated' });
    const firstResult = await first;
    expect(firstResult).toEqual({
      changed: true,
      sessionValidAfter: Math.floor(state.gate.invalidBefore.getTime() / 1000),
    });
    expect(authAdmin.setInitialCredential).toHaveBeenCalledTimes(1);
    expect(state.gate.state).toBe('completed');
    expect(state.gate.mutationId).toBeNull();
  });

  it('leaves an unknown provider outcome owned and blocks retry after a simulated worker crash', async () => {
    const state = { gate: gate() };
    const authAdmin = {
      setInitialCredential: vi.fn(async () => ({ kind: 'unknown' as const })),
      signOutGlobal: vi.fn(async () => ({ kind: 'signed_out' as const })),
    };
    const service = new CredentialOnboardingService(
      serializedDatabase(state) as never,
      { read: vi.fn(async () => ({ ...state.gate })) } as never,
      authAdmin as never,
      { record: vi.fn(async () => {}) } as never,
    );

    await expectCode(service.changePassword(owner(), 'access-token', { newPassword: 'Unknown-new-pass-48!' }), 'CREDENTIAL_RECONCILIATION_REQUIRED');
    expect(state.gate.mutationStatus).toBe('unknown');

    // A later process cannot interpret a timeout or stale lease as proof that
    // the first request stopped and therefore cannot issue a competing password.
    await expectCode(service.changePassword(owner(), 'access-token', { newPassword: 'Retry-new-pass-48!' }), 'CREDENTIAL_RECONCILIATION_REQUIRED');
    expect(authAdmin.setInitialCredential).toHaveBeenCalledTimes(1);
    expect(authAdmin.signOutGlobal).not.toHaveBeenCalled();
    expect(state.gate.state).toBe('change_required');
  });

  it('keeps the gate closed when Owner eligibility changes before completion', async () => {
    const state = { gate: gate() };
    // The first eligibility result is the mutation claim. Eligibility is then
    // rechecked after the atomic Auth update/revocation, when the Owner has been revoked.
    const database = serializedDatabase(state, ['eligible', 'eligible', 'eligible', 'ineligible']);
    const authAdmin = {
      setInitialCredential: vi.fn(async () => ({ kind: 'updated' as const })),
      signOutGlobal: vi.fn(async () => ({ kind: 'signed_out' as const })),
    };
    const service = new CredentialOnboardingService(
      database as never,
      { read: vi.fn(async () => ({ ...state.gate })) } as never,
      authAdmin as never,
      { record: vi.fn(async () => {}) } as never,
    );

    await expectCode(service.changePassword(owner(), 'access-token', { newPassword: 'Revoked-new-pass-48!' }), 'PASSWORD_CHANGE_NOT_APPLIED');
    expect(authAdmin.setInitialCredential).toHaveBeenCalledTimes(1);
    expect(authAdmin.signOutGlobal).not.toHaveBeenCalled();
    expect(state.gate.state).toBe('change_required');
    expect(state.gate.mutationStatus).toBe('auth_updated');

    await expectCode(service.changePassword(owner(), 'access-token', { newPassword: 'Late-new-pass-48!' }), 'CREDENTIAL_RECONCILIATION_REQUIRED');
    expect(authAdmin.setInitialCredential).toHaveBeenCalledTimes(1);
  });

  it('refuses Admin reissue while a first-change provider mutation is still unresolved', async () => {
    const active = gate({ mutationId: MUTATION_ID, mutationKind: 'password_change', mutationStatus: 'pending', mutationGeneration: 2 });
    const issuance = new CredentialIssuanceService(
      {} as never, {} as never, {} as never, {} as never, {} as never,
    );
    Object.assign(issuance, { readOperationContext: vi.fn(async () => ({
      operationId: OPERATION_ID,
      authUserId: OWNER_ID,
      organizationId: active.organizationId,
      organizationStatus: 'active',
      organizationName: 'Gym',
      email: 'owner@example.test',
    })) });
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({ for: async () => [active] }),
        }),
      }),
      execute: vi.fn(async () => []),
    };

    await expectCode((issuance as any).claimReissue(tx, ADMIN_ID, OPERATION_ID, 2, null), 'CREDENTIAL_RECONCILIATION_REQUIRED');
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('does not release an expired pending mutation when Auth receipt recovery is unknown', async () => {
    const active = gate({ mutationId: MUTATION_ID, mutationKind: 'password_change', mutationStatus: 'pending', mutationGeneration: 2 });
    const withIdentityWrite = vi.fn(async () => undefined);
    const database = {
      withIdentity: async (_identity: string, work: (tx: unknown) => Promise<unknown>) => work({
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [{
              generation: active.generation,
              operationId: active.operationId,
              mutationId: active.mutationId,
              mutationKind: active.mutationKind,
              mutationStatus: active.mutationStatus,
              mutationGeneration: active.mutationGeneration,
            }] }),
          }),
        }),
      }),
      withIdentityWrite,
    };
    const authAdmin = { findCredentialGeneration: vi.fn(async () => ({ kind: 'unknown' as const })) };
    const issuance = new CredentialIssuanceService(
      database as never, {} as never, {} as never, authAdmin as never, {} as never,
    );
    Object.assign(issuance, { readOperationContext: vi.fn(async () => ({
      operationId: OPERATION_ID,
      authUserId: OWNER_ID,
      organizationId: active.organizationId,
      organizationStatus: 'active',
      organizationName: 'Gym',
      email: 'owner@example.test',
    })) });

    await expectCode(issuance.reissueCredential(ADMIN_ID, OPERATION_ID), 'CREDENTIAL_RECONCILIATION_REQUIRED');
    expect(authAdmin.findCredentialGeneration).toHaveBeenCalledWith(OWNER_ID);
    expect(withIdentityWrite).not.toHaveBeenCalled();
  });
});

describe('minimal credential onboarding status', () => {
  it.each(['pending', 'unknown', 'auth_updated'])('does not offer another password write for %s ownership', async (mutationStatus) => {
    const state = { gate: gate({ mutationId: MUTATION_ID, mutationKind: 'password_change', mutationStatus, mutationGeneration: 2 }) };
    const service = new CredentialOnboardingService(
      serializedDatabase(state) as never,
      { read: async () => ({ ...state.gate }) } as never,
      {} as never, {} as never,
    );
    expect(await service.getStatus(owner())).toMatchObject({
      canChangePassword: false, nextStep: 'reconcile_password_change',
    });
  });

  it.each(['pending', 'unknown', 'auth_updated'])('resumes a receipt-confirmed %s change without another password write or logout', async (mutationStatus) => {
    const state = { gate: gate({ mutationId: MUTATION_ID, mutationKind: 'password_change', mutationStatus, mutationGeneration: 2 }) };
    const authAdmin = {
      findCredentialGeneration: vi.fn(async () => ({ kind: 'found', generation: 2, operationId: OPERATION_ID, mutationId: MUTATION_ID })),
      setInitialCredential: vi.fn(), signOutGlobal: vi.fn(),
    };
    const service = new CredentialOnboardingService(
      serializedDatabase(state) as never,
      { read: async () => ({ ...state.gate }) } as never,
      authAdmin as never, { record: vi.fn(async () => {}) } as never,
    );
    const resumed = await service.resumePasswordChange(owner());
    expect(resumed).toEqual({
      changed: true,
      sessionValidAfter: Math.floor(state.gate.invalidBefore.getTime() / 1000),
    });
    expect(state.gate.state).toBe('completed');
    expect(authAdmin.setInitialCredential).not.toHaveBeenCalled();
    expect(authAdmin.signOutGlobal).not.toHaveBeenCalled();
  });

  it.each([
    ['identity', { authUserId: STAFF_ID }, 'PASSWORD_CHANGE_NOT_REQUIRED'],
    ['generation', { generation: 3 }, 'CREDENTIAL_SUPERSEDED'],
    ['mutation generation', { mutationGeneration: 1 }, 'CREDENTIAL_RECONCILIATION_REQUIRED'],
    ['expiry', { expiresAt: new Date(0) }, 'PASSWORD_CHANGE_EXPIRED'],
    ['revocation', { state: 'revoked' }, 'CREDENTIAL_REVOKED'],
    ['missing anchor', { operationId: null }, 'CREDENTIAL_RECONCILIATION_REQUIRED'],
    ['ambiguous anchor', { staffOperationId: OPERATION_ID }, 'CREDENTIAL_RECONCILIATION_REQUIRED'],
  ] as const)('rejects a mismatched %s before reading the provider', async (_name, overrides, code) => {
    const state = { gate: gate({ mutationId: MUTATION_ID, mutationKind: 'password_change', mutationStatus: 'auth_updated', mutationGeneration: 2, ...overrides }) };
    const authAdmin = { findCredentialGeneration: vi.fn(), setInitialCredential: vi.fn() };
    const service = new CredentialOnboardingService(
      serializedDatabase(state) as never, { read: async () => ({ ...state.gate }) } as never,
      authAdmin as never, { record: vi.fn() } as never,
    );
    await expectCode(service.resumePasswordChange(owner()), code);
    expect(authAdmin.findCredentialGeneration).not.toHaveBeenCalled();
    expect(authAdmin.setInitialCredential).not.toHaveBeenCalled();
  });

  it.each(['change_required', 'completed'] as const)(
    'keeps provisioning status available with %s credentials and no business query',
    async (state) => {
      const limit = vi.fn(async () => [{ gate: gate({ state }), organizationStatus: 'provisioning' }]);
      const database = {
        withIdentity: async (_id: string, work: (tx: any) => unknown) =>
          work({ select: () => ({ from: () => ({ where: () => ({ limit }) }) }) }),
      };
      const service = new CredentialOnboardingService(
        database as never,
        { read: async () => gate({ state }) } as never,
        {} as never,
        {} as never,
      );
      expect(await service.getStatus(owner())).toMatchObject({
        credentialState: state,
        organizationStatus: 'provisioning',
        nextStep:
          state === 'completed' ? 'create_first_site' : 'change_password',
      });
      expect(limit).toHaveBeenCalledOnce();
    },
  );
});
