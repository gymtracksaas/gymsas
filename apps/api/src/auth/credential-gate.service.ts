import {
  ForbiddenException,
  Injectable,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import {
  DatabaseService,
  type DatabaseTransaction,
  type IdentityBinder,
  type IdentityReadBudget,
  type ReadLane,
} from '../database/database.service.js';
import {
  ReadDeadlineExceeded,
  ReadRequestCancelled,
  reserveReadStatement,
} from '../database/read-budget.js';
import { credentialGates } from '../database/schema/credential-gates.schema.js';
import { isDatabaseTimeout, runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { attachSanitizedErrorMetadata } from '../telemetry/telemetry.errors.js';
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
const ORGANIZATION_SETUP_REQUIRED_CODE = 'ORGANIZATION_SETUP_REQUIRED';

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

export const sessionInvalidated: CredentialGateDenial = {
  kind: 'deny', status: 401, code: SESSION_INVALIDATED_CODE,
};

/** Build the HTTP exception of a denial without exposing any row detail. */
export function credentialGateException(denial: CredentialGateDenial): HttpException {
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

const credentialGateResponses = new WeakSet<object>();

export function isCredentialGateResponse(body: string | object): boolean {
  return typeof body === 'object' && credentialGateResponses.has(body);
}

export type CredentialGateFailureCategory =
  | 'read_cancelled'
  | 'read_deadline_exceeded'
  | 'read_timeout'
  | 'credential_gate_unavailable';

export function classifyCredentialGateFailure(error: unknown): CredentialGateFailureCategory {
  if (error instanceof CredentialGateReadException && error.failureCategory) {
    return error.failureCategory;
  }
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current instanceof ReadRequestCancelled) return 'read_cancelled';
    if (current instanceof ReadDeadlineExceeded) return 'read_deadline_exceeded';
    if ('code' in current && current.code === 'ETIMEDOUT') return 'read_timeout';
    current = current.cause;
  }
  if (isDatabaseTimeout(error)) return 'read_timeout';
  return 'credential_gate_unavailable';
}

export class CredentialGateReadException extends HttpException {
  constructor(
    response: string | object,
    status: number,
    readonly failureCategory?: CredentialGateFailureCategory,
  ) {
    super(response, status);
    if (typeof response === 'object') credentialGateResponses.add(response);
  }
}

export function credentialGateReadDenial(denial: CredentialGateDenial): CredentialGateReadException {
  const exception = credentialGateException(denial);
  return new CredentialGateReadException(exception.getResponse(), exception.getStatus());
}

export function credentialStatusUnavailable(sourceError?: unknown): CredentialGateReadException {
  const failureCategory = sourceError !== undefined
    ? classifyCredentialGateFailure(sourceError)
    : 'credential_gate_unavailable';
  const exception = new CredentialGateReadException({
    statusCode: 503,
    code: 'CREDENTIAL_STATUS_UNAVAILABLE',
    message: 'Credential status is unavailable',
  }, 503, failureCategory);
  if (sourceError !== undefined) attachSanitizedErrorMetadata(exception, sourceError);
  return exception;
}

export const credentialGateProjection = {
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
};

export function normalizeCredentialGate(
  row: Pick<typeof credentialGates.$inferSelect, keyof typeof credentialGateProjection> | undefined,
): CredentialGateRow | null {
  if (!row) return null;
  if (
    row.state !== 'change_required' &&
    row.state !== 'completed' &&
    row.state !== 'revoked'
  ) {
    return { ...row, state: 'change_required' };
  }
  return { ...row, state: row.state };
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
      .select(credentialGateProjection)
      .from(credentialGates)
      .where(eq(credentialGates.authUserId, authUserId))
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    return normalizeCredentialGate(row);
  }

  /**
   * Evaluate the gate of a verified identity on its own short read
   * transaction. A database failure is the guard's fail-closed case; it is not
   * an "allow".
   */
  async evaluate(user: AuthenticatedUser): Promise<CredentialGateDecision> {
    return this.database.withIdentity(user.id, (tx) => this.evaluateInTransaction(tx, user));
  }

  async isSessionActive(user: AuthenticatedUser): Promise<boolean> {
    if (user.sessionId === undefined) return true;
    return this.database.withIdentity(user.id, async (tx) => {
      const [row] = await tx.execute<{ active: boolean }>(sql`
        SELECT private.session_is_active(${user.sessionId}::uuid) AS active
      `);
      return row?.active === true;
    });
  }

  async withAllowedIdentityRead<T>(
    user: AuthenticatedUser,
    work: (tx: DatabaseTransaction) => Promise<T>,
    budget?: IdentityReadBudget,
    isolation?: 'repeatable read',
    lane?: ReadLane,
  ): Promise<T> {
    const bounded = budget
      ? async (tx: DatabaseTransaction) => {
        await reserveReadStatement(tx, budget);
        return work(tx);
      }
      : work;
    const { bind, evaluate } = this.bootstrapGate(user);
    const readBudget = budget && lane ? { ...budget, lane } : budget;
    return this.gated(
      user,
      bounded,
      (read) => this.database.withIdentity(user.id, read, isolation, readBudget, lane ?? readBudget?.lane ?? 'light', bind),
      evaluate,
    );
  }

  async withAllowedIdentityWrite<T>(
    user: AuthenticatedUser,
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    const { bind, evaluate } = this.bootstrapGate(user);
    return this.gated(user, work, (write) => this.database.withIdentityWrite(user.id, write, bind), evaluate);
  }

  async assertAllowedInTransaction(tx: DatabaseTransaction, user: AuthenticatedUser): Promise<void> {
    let decision: CredentialGateDecision;
    try {
      decision = await this.evaluateInTransaction(tx, user);
    } catch (error) {
      throw credentialStatusUnavailable(error);
    }
    if (decision.kind === 'deny') throw credentialGateReadDenial(decision);
  }

  private bootstrapGate(user: AuthenticatedUser): {
    bind: IdentityBinder;
    evaluate: (tx: DatabaseTransaction) => Promise<CredentialGateDecision>;
  } {
    let bootstrap: { row: GateDecisionRow | undefined } | undefined;
    const bind: IdentityBinder = async (tx, binding) => {
      const [row] = await runObservedDatabaseTransaction('credential_gate', () => tx.execute<GateDecisionRow>(sql`
        SELECT * FROM private.bootstrap_session_read(
          ${binding.authUserId}::uuid,
          ${user.sessionId ?? null}::uuid,
          ${binding.statementTimeoutMs ?? null}::integer,
          ${binding.lockTimeoutMs ?? null}::integer
        )
      `));
      bootstrap = { row };
    };
    const evaluate = (tx: DatabaseTransaction) => bootstrap
      ? Promise.resolve(decideGateRow(bootstrap.row, user))
      : this.evaluateInTransaction(tx, user);
    return { bind, evaluate };
  }

  private async gated<T>(
    user: AuthenticatedUser,
    work: (tx: DatabaseTransaction) => Promise<T>,
    transaction: (work: (tx: DatabaseTransaction) => Promise<T>) => Promise<T>,
    evaluate: (tx: DatabaseTransaction) => Promise<CredentialGateDecision> = (tx) => this.evaluateInTransaction(tx, user),
  ): Promise<T> {
    let gateEvaluated = false;
    try {
      return await transaction(async (tx) => {
        const decision = await evaluate(tx);
        gateEvaluated = true;
        if (decision.kind === 'deny') throw credentialGateReadDenial(decision);
        return work(tx);
      });
    } catch (error) {
      if (gateEvaluated) throw error;
      throw credentialStatusUnavailable(error);
    }
  }

  private async evaluateInTransaction(
    tx: DatabaseTransaction,
    user: AuthenticatedUser,
  ): Promise<CredentialGateDecision> {
    const [row] = await runObservedDatabaseTransaction('credential_gate', () => tx.execute<GateDecisionRow>(sql`
      SELECT
        g.auth_user_id AS "authUserId",
        g.generation,
        g.state,
        g.organization_id AS "organizationId",
        g.operation_id AS "operationId",
        g.staff_operation_id AS "staffOperationId",
        g.issued_at AS "issuedAt",
        g.expires_at AS "expiresAt",
        g.invalid_before AS "invalidBefore",
        g.completed_at AS "completedAt",
        g.revoked_at AS "revokedAt",
        g.mutation_id AS "mutationId",
        g.mutation_kind AS "mutationKind",
        g.mutation_status AS "mutationStatus",
        g.mutation_generation AS "mutationGeneration",
        private.credential_gate_allows_business_access() AS allowed,
        private.credential_onboarding_organization_status() AS "organizationStatus",
        private.session_is_active(${user.sessionId ?? null}::uuid) AS "sessionActive"
      FROM (SELECT 1) AS anchor
      LEFT JOIN private.credential_gates g ON g.auth_user_id = ${user.id}
      LIMIT 1
    `));
    return decideGateRow(row, user);
  }
}

function decideGateRow(row: GateDecisionRow | undefined, user: AuthenticatedUser): CredentialGateDecision {
  if (user.sessionId !== undefined && row?.sessionActive !== true) return sessionInvalidated;
  const decision = decideGateAccess(
    gateFromQuery(row),
    user.issuedAt,
    user.credentialGeneration,
    new Date(),
  );
  if (decision.kind === 'deny') return decision;
  return row?.allowed === true &&
    (row.organizationStatus === null ||
      row.organizationStatus === 'active' ||
      row.organizationStatus === 'suspended')
    ? decision
    : { kind: 'deny', status: 403, code: ORGANIZATION_SETUP_REQUIRED_CODE };
}

type GateDecisionRow = GateQueryRow & {
  readonly sessionActive: boolean | null;
  readonly allowed: boolean | null;
  readonly organizationStatus: string | null;
};

type GateQueryRow = {
  readonly authUserId: string | null;
  readonly generation: number | null;
  readonly state: string | null;
  readonly organizationId: string | null;
  readonly operationId: string | null;
  readonly staffOperationId: string | null;
  readonly issuedAt: Date | string | null;
  readonly expiresAt: Date | string | null;
  readonly invalidBefore: Date | string | null;
  readonly completedAt: Date | string | null;
  readonly revokedAt: Date | string | null;
  readonly mutationId: string | null;
  readonly mutationKind: string | null;
  readonly mutationStatus: string | null;
  readonly mutationGeneration: number | null;
};

function gateFromQuery(row: GateQueryRow | undefined): CredentialGateRow | null {
  if (!row?.authUserId) return null;
  const state =
    row.state === 'completed' || row.state === 'revoked'
      ? row.state
      : 'change_required';
  return {
    authUserId: row.authUserId,
    generation: Number(row.generation ?? 0),
    state,
    organizationId: row.organizationId ?? '',
    operationId: row.operationId,
    staffOperationId: row.staffOperationId,
    issuedAt: new Date(row.issuedAt as Date | string),
    expiresAt: new Date(row.expiresAt as Date | string),
    invalidBefore: new Date(row.invalidBefore as Date | string),
    completedAt: row.completedAt
      ? new Date(row.completedAt as Date | string)
      : null,
    revokedAt: row.revokedAt ? new Date(row.revokedAt as Date | string) : null,
    mutationId: row.mutationId,
    mutationKind: row.mutationKind,
    mutationStatus: row.mutationStatus,
    mutationGeneration: row.mutationGeneration,
  };
}
