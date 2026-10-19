import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import {
  assertCustomerPermission,
  resolveScope,
  type CustomerPermissionRequest,
} from '../customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import {
  isPermissionAllowedForResource,
  isPermissionKey,
} from './permission-catalog.js';
import { RbacRolloutState } from './rbac-rollout.js';

/**
 * Verified caller identity. Only the subject of a signature-checked JWT is ever
 * supplied here; never a body/header value, a role claim, or a permission array.
 */
export type AuthorizationPrincipal = {
  authUserId: string;
};

export type AuthorizationIntent = 'read' | 'write';

export type AuthorizationRequest = CustomerPermissionRequest & {
  organizationId: string;
  intent: AuthorizationIntent;
};

export type AuthorizationDenialReason =
  | 'forbidden'
  | 'organization_not_active'
  | 'not_found';

export type AuthorizationDecision =
  | { allowed: true }
  | { allowed: false; reason: AuthorizationDenialReason };

/**
 * Shared, live action authorization decision.
 *
 * Runs entirely on the caller-supplied restricted-runtime transaction, so the
 * decision is resolved inside the same identity-scoped transaction as the work
 * it authorizes. It re-reads the live membership on every call: a deactivated
 * membership, a removed role grant, or a revoked site assignment denies the
 * next request even when the JWT is still cryptographically valid.
 *
 * The organisation is bound to the verified principal through the membership
 * row, never trusted from the request. Every unrecognised role, undeclared
 * action, missing grant and disabled rollout action denies.
 *
 * The action binding is validated here for *every* principal, including Owner
 * and Manager: a missing or unknown action key, or one that does not belong to
 * the declared resource, denies before any scope is resolved. The legacy route
 * wrappers (`withCustomerRead` / `withCustomerWrite`) deliberately stay
 * unannotated and are unaffected — this precondition is the evaluator's own
 * contract, not a new requirement on every existing wrapper.
 *
 * This composes the same resolution and assertion the customer-scope helpers
 * use, so a direct caller and a `withCustomerRead`/`withCustomerWrite` route can
 * never diverge in their role, tenant, site and lifecycle decisions.
 */
export async function authorizeAction(
  tx: DatabaseTransaction,
  principal: AuthorizationPrincipal,
  request: AuthorizationRequest,
  rollout: RbacRolloutState = RbacRolloutState.disabled(),
): Promise<AuthorizationDecision> {
  const { organizationId, intent, resource, permission, siteId } = request;

  // Canonical action binding. Denied for every principal, including Owner, so a
  // caller cannot obtain an allow decision for an action it did not declare or
  // for an action that belongs to another resource.
  if (
    permission === undefined ||
    !isPermissionKey(permission) ||
    !isPermissionAllowedForResource(resource, permission)
  ) {
    return { allowed: false, reason: 'forbidden' };
  }

  try {
    const scope = await resolveScope(tx, principal.authUserId, organizationId);
    assertCustomerPermission(
      scope,
      { resource, permission, ...(siteId === undefined ? {} : { siteId }) },
      intent === 'write',
      rollout,
    );
    return { allowed: true };
  } catch (error) {
    if (error instanceof CustomerDomainError) {
      return { allowed: false, reason: denialReasonFor(error) };
    }
    throw error;
  }
}

function denialReasonFor(error: CustomerDomainError): AuthorizationDenialReason {
  const response = error.getResponse();
  const code =
    typeof response === 'object' && response !== null
      ? (response as { code?: unknown }).code
      : undefined;
  if (code === 'ORGANIZATION_NOT_ACTIVE') return 'organization_not_active';
  if (code === 'NOT_FOUND') return 'not_found';
  return 'forbidden';
}
