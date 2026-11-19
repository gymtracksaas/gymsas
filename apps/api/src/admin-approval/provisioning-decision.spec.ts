import {
  decideProvisioningAction,
  type ProvisioningOperationState,
} from './provisioning-decision.js';

const now = new Date('2026-10-22T10:00:00Z');

function state(overrides: Partial<ProvisioningOperationState> = {}): ProvisioningOperationState {
  return {
    status: 'claimed',
    stage: 'claimed',
    attempt: 0,
    fence: 0,
    leaseExpiresAt: null,
    heldAt: null,
    authUserId: null,
    failureCode: null,
    ...overrides,
  };
}

describe('the provisioning decision table', () => {
  it('creates the principal only while the provider provably never ran', () => {
    expect(decideProvisioningAction(state({ attempt: 0 }), now)).toEqual({
      kind: 'proceed',
      action: 'create_principal',
    });
  });

  it('never creates the principal again once a lease was taken', () => {
    expect(decideProvisioningAction(state({ attempt: 1 }), now)).toEqual({
      kind: 'proceed',
      action: 'reconcile_principal',
    });
    expect(decideProvisioningAction(state({ attempt: 4 }), now)).toEqual({
      kind: 'proceed',
      action: 'reconcile_principal',
    });
  });

  it('refuses a live lease with the in-progress conflict', () => {
    const decision = decideProvisioningAction(
      state({ attempt: 1, leaseExpiresAt: new Date('2026-10-22T10:00:30Z') }),
      now,
    );
    expect(decision).toEqual({ kind: 'conflict', code: 'APPROVAL_IN_PROGRESS' });
  });

  it('takes over an expired lease', () => {
    const decision = decideProvisioningAction(
      state({ attempt: 1, leaseExpiresAt: new Date('2026-10-22T09:59:00Z') }),
      now,
    );
    expect(decision).toEqual({ kind: 'proceed', action: 'reconcile_principal' });
  });

  it('finalizes an operation whose principal is recorded', () => {
    expect(
      decideProvisioningAction(
        state({ status: 'auth_pending', stage: 'principal_created', attempt: 1, authUserId: 'principal-1' }),
        now,
      ),
    ).toEqual({ kind: 'proceed', action: 'finalize' });
  });

  it('reports a finalized operation without writing', () => {
    expect(
      decideProvisioningAction(
        state({ status: 'finalized', stage: 'finalized', attempt: 1, authUserId: 'principal-1' }),
        now,
      ),
    ).toEqual({ kind: 'report' });
  });

  it('refuses a held operation', () => {
    expect(
      decideProvisioningAction(
        state({ status: 'held', heldAt: new Date('2026-10-22T09:00:00Z') }),
        now,
      ),
    ).toEqual({ kind: 'conflict', code: 'APPROVAL_HELD' });
  });

  it('refuses a reconciliation-required operation and never resumes it', () => {
    expect(
      decideProvisioningAction(
        state({ status: 'reconciliation_required', attempt: 1, failureCode: 'AUTH_OUTCOME_UNKNOWN' }),
        now,
      ),
    ).toEqual({ kind: 'conflict', code: 'APPROVAL_RECONCILIATION_REQUIRED' });
  });

  it('resumes a failed operation that recorded its principal', () => {
    expect(
      decideProvisioningAction(
        state({
          status: 'failed',
          attempt: 2,
          authUserId: 'principal-1',
          failureCode: 'PROVISIONING_INTERNAL_ERROR',
        }),
        now,
      ),
    ).toEqual({ kind: 'proceed', action: 'finalize' });
  });

  it('reports a failed operation whose outcome cannot change', () => {
    for (const failureCode of [
      'AUTH_EMAIL_EXISTS',
      'ORGANIZATION_ID_CONFLICT',
      'ORGANIZATION_SLUG_CONFLICT',
      'OWNER_ALREADY_EXISTS',
      'APPLICATION_NOT_APPROVED',
    ]) {
      expect(
        decideProvisioningAction(
          state({ status: 'failed', attempt: 1, failureCode }),
          now,
        ),
      ).toEqual({ kind: 'report' });
    }
  });

  it('retries the create after a request the provider refused', () => {
    expect(
      decideProvisioningAction(
        state({ status: 'failed', attempt: 1, failureCode: 'AUTH_REQUEST_REJECTED' }),
        now,
      ),
    ).toEqual({ kind: 'proceed', action: 'create_principal' });
  });

  it('reconciles a failed operation whose provider outcome is unknown', () => {
    expect(
      decideProvisioningAction(
        state({ status: 'failed', attempt: 1, failureCode: 'PROVISIONING_INTERNAL_ERROR' }),
        now,
      ),
    ).toEqual({ kind: 'proceed', action: 'reconcile_principal' });
  });
});
