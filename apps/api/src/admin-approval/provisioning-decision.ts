/**
 * The lease, attempt and fence decision table (GYM-78).
 *
 * It is the single place that decides what a worker may do with a provisioning
 * operation it finds, and it is a pure function so the whole table can be
 * tested without a database, a provider or a clock.
 *
 * The two facts the table rests on:
 *   * `attempt` counts lease acquisitions, and the provider is only ever
 *     called after one. `attempt = 0` therefore proves the provider never
 *     ran; `attempt >= 1` does not.
 *   * the Auth principal id was reserved before the external call, so a
 *     principal that carries that reserved id was created by THIS operation.
 *     Recovery is authorised by that correlation, never by an address match.
 */

export const PROVISIONING_STATUSES = [
  'claimed',
  'auth_pending',
  'finalized',
  'failed',
  'reconciliation_required',
  'held',
] as const;
export type ProvisioningStatus = (typeof PROVISIONING_STATUSES)[number];

export const PROVISIONING_STAGES = [
  'claimed',
  'principal_created',
  'finalized',
  'organization_created',
  'owner_created',
] as const;
export type ProvisioningStage = (typeof PROVISIONING_STAGES)[number];

/**
 * The safe failure codes.
 *
 * A code is a fixed token, never a provider message and never a SQL fragment.
 */
export const PROVISIONING_FAILURE_CODES = [
  'AUTH_EMAIL_EXISTS',
  'AUTH_REQUEST_REJECTED',
  'AUTH_OUTCOME_UNKNOWN',
  'ORGANIZATION_ID_CONFLICT',
  'ORGANIZATION_SLUG_CONFLICT',
  'OWNER_ALREADY_EXISTS',
  'APPLICATION_NOT_APPROVED',
  'PROVISIONING_INTERNAL_ERROR',
] as const;
export type ProvisioningFailureCode = (typeof PROVISIONING_FAILURE_CODES)[number];

/**
 * The failure codes that cannot be resolved by retrying.
 *
 * Every one of them names an outcome that is already proven, and the
 * derivation that produced it is deterministic, so a retry would produce the
 * same answer. The attempt is reported, not repeated.
 */
export const TERMINAL_FAILURE_CODES: readonly ProvisioningFailureCode[] = [
  'AUTH_EMAIL_EXISTS',
  'ORGANIZATION_ID_CONFLICT',
  'ORGANIZATION_SLUG_CONFLICT',
  'OWNER_ALREADY_EXISTS',
  'APPLICATION_NOT_APPROVED',
];

/** The conflict codes the approval routes answer with. */
export const APPROVAL_CONFLICT_CODES = [
  'APPLICATION_DECISION_STALE',
  'APPLICATION_ALREADY_DECIDED',
  'APPROVAL_IN_PROGRESS',
  'APPROVAL_RECONCILIATION_REQUIRED',
  'APPROVAL_HELD',
] as const;
export type ApprovalConflictCode = (typeof APPROVAL_CONFLICT_CODES)[number];

/** The state of one operation, as the decision table sees it. */
export type ProvisioningOperationState = {
  readonly status: ProvisioningStatus;
  readonly stage: ProvisioningStage;
  readonly attempt: number;
  readonly fence: number;
  readonly leaseExpiresAt: Date | null;
  readonly heldAt: Date | null;
  readonly authUserId: string | null;
  readonly failureCode: string | null;
};

/** What a worker may do with the operation it found. */
export type ProvisioningDecision =
  | { readonly kind: 'report' }
  | { readonly kind: 'conflict'; readonly code: ApprovalConflictCode }
  | {
      readonly kind: 'proceed';
      readonly action:
        | 'create_principal'
        | 'reconcile_principal'
        | 'finalize';
    };

/**
 * Decide what may happen next.
 *
 * `now` is the moment the decision is taken; a lease is live while it has not
 * expired yet.
 */
export function decideProvisioningAction(
  state: ProvisioningOperationState,
  now: Date,
): ProvisioningDecision {
  // A hold is the security stop itself: nothing is written while it stands.
  if (state.status === 'held') {
    return { kind: 'conflict', code: 'APPROVAL_HELD' };
  }

  // The outcome of a reconciliation-required operation is unknown. It is never
  // resumed automatically.
  if (state.status === 'reconciliation_required') {
    return { kind: 'conflict', code: 'APPROVAL_RECONCILIATION_REQUIRED' };
  }

  // The operation is complete. The recorded outcome is the answer.
  if (state.status === 'finalized') {
    return { kind: 'report' };
  }

  // A live lease means another worker may still be inside the provider call.
  if (
    state.leaseExpiresAt !== null &&
    state.leaseExpiresAt.getTime() > now.getTime()
  ) {
    return { kind: 'conflict', code: 'APPROVAL_IN_PROGRESS' };
  }

  if (state.status === 'failed') {
    if (
      state.failureCode !== null &&
      (TERMINAL_FAILURE_CODES as readonly string[]).includes(state.failureCode)
    ) {
      // The outcome is known and a retry cannot change it.
      return { kind: 'report' };
    }
    if (state.failureCode === 'AUTH_REQUEST_REJECTED') {
      // The provider refused the request and created nothing, so the create
      // may be attempted again with the same reserved id.
      return { kind: 'proceed', action: 'create_principal' };
    }
    if (state.authUserId !== null) {
      // The principal is recorded: the finalize may run again without ever
      // calling the provider.
      return { kind: 'proceed', action: 'finalize' };
    }
    if (state.attempt === 0) {
      return { kind: 'proceed', action: 'create_principal' };
    }
    return { kind: 'proceed', action: 'reconcile_principal' };
  }

  if (state.status === 'auth_pending') {
    // The provider already ran and the principal is recorded.
    return { kind: 'proceed', action: 'finalize' };
  }

  // claimed
  if (state.authUserId !== null) {
    return { kind: 'proceed', action: 'finalize' };
  }
  if (state.attempt === 0) {
    // The provider provably never ran.
    return { kind: 'proceed', action: 'create_principal' };
  }
  // The provider may already have run. The principal may only be adopted if
  // the reserved id proves it.
  return { kind: 'proceed', action: 'reconcile_principal' };
}
