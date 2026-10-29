import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { credentialGates } from '../database/schema/credential-gates.schema.js';
import type { AuthenticatedUser } from './auth-user.js';

/**
 * The durable identity-level credential gate (GYM-79).
 *
 * The gate is read live on every protected API request. It is never derived
 * from a JWT claim, user metadata or a browser-supplied flag: a refreshed
 * session, a replayed token and a token minted before the gate was set are all
 * evaluated against the database row.
 *
 * Two independent facts decide access once a gate exists:
 *
 *   - `state` (plus the 72-hour window) decides whether the identity has
 *     completed the required change at all;
 *   - `invalid_before` refuses access tokens issued at or before the moment a
 *     completed change cut the old sessions off. This is what makes a
 *     pre-change token useless even after the gate flips to `completed`, and it
 *     does not depend on provider revocation being instantaneous.
 */

export type CredentialGateState = 'change_required' | 'completed' | 'revoked';

export type CredentialGateRow = {
  readonly authUserId: string;
  readonly generation: number;
  readonly state: CredentialGateState;
  readonly organizationId: string;
  readonly operationId: string | null;
  readonly staffOperationId: string | null;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly invalidBefore: Date;
  readonly completedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly mutationId: string | null;
  readonly mutationKind: string | null;
  readonly mutationStatus: string | null;
  readonly mutationGeneration: number | null;
};

/** The safe denial codes the guard and the change endpoint answer with. */
export const PASSWORD_CHANGE_REQUIRED_CODE = 'PASSWORD_CHANGE_REQUIRED';
export const PASSWORD_CHANGE_EXPIRED_CODE = 'PASSWORD_CHANGE_EXPIRED';
export const CREDENTIAL_REVOKED_CODE = 'CREDENTIAL_REVOKED';
export const SESSION_INVALIDATED_CODE = 'SESSION_INVALIDATED';
export const ORGANIZATION_SETUP_REQUIRED_CODE = 'ORGANIZATION_SETUP_REQUIRED';

export type CredentialGateDenial = {
  readonly kind: 'deny';
  /** 403 for a gate that still applies; 401 for a cut-off session. */
  readonly status: 401 | 403;
  readonly code:
    | typeof PASSWORD_CHANGE_REQUIRED_CODE
    | typeof PASSWORD_CHANGE_EXPIRED_CODE
    | typeof CREDENTIAL_REVOKED_CODE
    | typeof SESSION_INVALIDATED_CODE
    | typeof ORGANIZATION_SETUP_REQUIRED_CODE;
};

export type CredentialGateDecision =
  { readonly kind: 'allow' } | CredentialGateDenial;

/**
 * Pure decision over one gate row, one token issue time and one clock reading.
 *
 * `issuedAtSeconds` is the JWT `iat` in whole seconds. The comparison is
 * deliberately conservative: a token issued in the same second the change
 * completed is refused, because the DB cutoff carries milliseconds the token
 * cannot express. Refusing one extra second is safe; accepting a pre-change
 * token is not.
 *
 * The function is exported so the whole table can be tested without a provider,
 * a database or a clock.
 */
export function decideGateAccess(
  gate: CredentialGateRow | null,
  issuedAtSeconds: number | undefined,
  credentialGeneration: number | undefined,
  now: Date,
): CredentialGateDecision {
  // No gate: a normal identity (including Platform Admins and legacy staff)
  // goes through the existing live authorization unchanged.
  if (gate === null) return { kind: 'allow' };

  if (gate.state === 'completed') {
    // A fresh token can still carry a delayed, stale Auth metadata write.
    // Issue time alone cannot distinguish that token from the completed
    // generation, so both the provider-signed generation and cutoff must pass.
    if (credentialGeneration !== gate.generation) {
      return { kind: 'deny', status: 401, code: SESSION_INVALIDATED_CODE };
    }
    const issuedAt = issuedAtSeconds ?? 0;
    const cutoffSeconds = Math.floor(gate.invalidBefore.getTime() / 1000);
    return issuedAt > cutoffSeconds
      ? { kind: 'allow' }
      : { kind: 'deny', status: 401, code: SESSION_INVALIDATED_CODE };
  }

  if (gate.state === 'revoked') {
    return { kind: 'deny', status: 403, code: CREDENTIAL_REVOKED_CODE };
  }

  // change_required. Expiry locks the identity until an Admin reissue; it never
  // turns the gate off and never restores business access.
  return gate.expiresAt.getTime() <= now.getTime()
    ? { kind: 'deny', status: 403, code: PASSWORD_CHANGE_EXPIRED_CODE }
    : { kind: 'deny', status: 403, code: PASSWORD_CHANGE_REQUIRED_CODE };
}

/** Build the HTTP exception of a denial without exposing any row detail. */
export function credentialGateException(denial: CredentialGateDenial): Error {
  const body = { statusCode: denial.status, code: denial.code };
  if (denial.status === 401) {
    return new UnauthorizedException({
      ...body,
      message: 'Session is no longer valid',
    });
  }
  return new ForbiddenException({
    ...body,
    message:
      denial.code === ORGANIZATION_SETUP_REQUIRED_CODE
        ? 'Organization setup must be completed'
        : denial.code === CREDENTIAL_REVOKED_CODE
          ? 'Credential access is revoked'
          : denial.code === PASSWORD_CHANGE_EXPIRED_CODE
            ? 'The initial credential has expired'
            : 'A password change is required',
  });
}

@Injectable()
export class CredentialGateService {
  constructor(private readonly database: DatabaseService) {}

  /** Read the gate for one verified identity inside an existing transaction. */
  async read(
    tx: DatabaseTransaction,
    authUserId: string,
    lock = false,
  ): Promise<CredentialGateRow | null> {
    const query = tx
      .select({
        authUserId: credentialGates.authUserId,
        generation: credentialGates.generation,
        state: credentialGates.state,
        organizationId: credentialGates.organizationId,
        operationId: credentialGates.operationId,
        staffOperationId: credentialGates.staffOperationId,
        issuedAt: credentialGates.issuedAt,
        expiresAt: credentialGates.expiresAt,
        invalidBefore: credentialGates.invalidBefore,
        completedAt: credentialGates.completedAt,
        revokedAt: credentialGates.revokedAt,
        mutationId: credentialGates.mutationId,
        mutationKind: credentialGates.mutationKind,
        mutationStatus: credentialGates.mutationStatus,
        mutationGeneration: credentialGates.mutationGeneration,
      })
      .from(credentialGates)
      .where(eq(credentialGates.authUserId, authUserId))
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) return null;
    if (
      row.state !== 'change_required' &&
      row.state !== 'completed' &&
      row.state !== 'revoked'
    ) {
      // A state outside the closed vocabulary is corruption, not an unlock.
      return { ...row, state: 'change_required' };
    }
    return { ...row, state: row.state };
  }

  /**
   * Evaluate the gate of a verified identity on its own short read
   * transaction. A database failure is the guard's fail-closed case; it is not
   * an "allow".
   */
  async evaluate(user: AuthenticatedUser): Promise<CredentialGateDecision> {
    return this.database.withIdentity(user.id, async (tx) => {
      const gate = await this.read(tx, user.id);
      const decision = decideGateAccess(
        gate,
        user.issuedAt,
        user.credentialGeneration,
        new Date(),
      );
      if (decision.kind === 'deny') return decision;
      // Completion unlocks credentials, not a provisioning organization's
      // business routes. Use the restrictive RLS predicate and require the new
      // status projection too: a pre-GYM-96 schema must fail closed.
      const [row] = await tx.execute<{
        allowed: boolean;
        organizationStatus: string | null;
      }>(sql`
        SELECT private.credential_gate_allows_business_access() AS allowed,
          private.credential_onboarding_organization_status() AS "organizationStatus"
      `);
      return row?.allowed === true &&
        (row.organizationStatus === null ||
          row.organizationStatus === 'active' ||
          row.organizationStatus === 'suspended')
        ? decision
        : { kind: 'deny', status: 403, code: ORGANIZATION_SETUP_REQUIRED_CODE };
    });
  }
}
