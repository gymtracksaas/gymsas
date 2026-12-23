import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CredentialGateService,
  credentialGateProjection,
  normalizeCredentialGate,
  type CredentialGateRow,
  PASSWORD_CHANGE_EXPIRED_CODE,
} from '../auth/credential-gate.service.js';
import { AuthAdminService } from '../auth-admin/auth-admin.service.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import { credentialGates } from '../database/schema/credential-gates.schema.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { isAcceptableNewPassword } from './temporary-password.js';

/**
 * Credential onboarding is reachable with a verified identity while business
 * access remains gated. Admin password updates commit the password, correlation
 * receipt and global refresh-session revocation together. Completion then locks
 * the live gate and commits the session cutoff and audit atomically. Recovery
 * reads that exact receipt; it never dispatches another provider write.
 */

export type OnboardingCredentialState =
  | 'change_required'
  | 'expired'
  | 'revoked'
  | 'superseded'
  | 'completed'
  | 'none';

export type OnboardingNextStep =
  | 'change_password'
  | 'reconcile_password_change'
  | 'await_admin_reissue'
  | 'create_first_site'
  | 'workspace';

export interface OnboardingStatus {
  readonly credentialState: OnboardingCredentialState;
  readonly canChangePassword: boolean;
  readonly nextStep: OnboardingNextStep;
  readonly organizationStatus: 'provisioning' | 'active' | 'suspended' | null;
  readonly expiresAt: string | null;
}

export interface PasswordChangeView {
  readonly changed: true;
  readonly sessionValidAfter: number;
}

function passwordChangeBody(body: unknown): { newPassword: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'INVALID_PASSWORD_CHANGE',
      message: 'A new password is required',
    });
  }
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== 'newPassword')) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'INVALID_PASSWORD_CHANGE',
      message: 'A new password is required',
    });
  }
  if (!isAcceptableNewPassword(record['newPassword'])) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'PASSWORD_POLICY_REJECTED',
      message: 'The new password does not meet the required policy',
    });
  }
  return { newPassword: record['newPassword'] };
}

function requirePasswordSignIn(user: AuthenticatedUser): void {
  if (user.withoutPasswordSignIn) {
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PASSWORD_SIGN_IN_REQUIRED',
      message: 'Sign in with your temporary password to continue',
    });
  }
}

function conflict(code: string, message: string): ConflictException {
  return new ConflictException({ statusCode: 409, code, message });
}

@Injectable()
export class CredentialOnboardingService {
  constructor(
    private readonly database: DatabaseService,
    private readonly gates: CredentialGateService,
    private readonly authAdmin: AuthAdminService,
    private readonly audit: AdminAuditService,
  ) {}

  /** The one allowlisted read while the gate is set. */
  async getStatus(user: AuthenticatedUser): Promise<OnboardingStatus> {
    return this.database.withIdentity(user.id, async (tx) => {
      const [row] = await runObservedDatabaseTransaction('credential_onboarding', async () =>
        tx.select({
          gate: credentialGateProjection,
          organizationStatus: sql<OnboardingStatus['organizationStatus']>`
            private.credential_onboarding_organization_status()
          `,
        })
          .from(credentialGates)
          .where(eq(credentialGates.authUserId, user.id))
          .limit(1),
      );
      const gate = normalizeCredentialGate(row?.gate);
      if (gate === null) {
        return {
          credentialState: 'none',
          canChangePassword: false,
          nextStep: 'workspace',
          organizationStatus: null,
          expiresAt: null,
        };
      }

      const organizationStatus = row?.organizationStatus ?? null;

      // The signed Auth claim binds this session to the provider-side
      // generation. It fails closed if a delayed/unknown Auth request races an
      // Admin rotation and leaves an older generation at the provider.
      if (gate.state === 'change_required' && user.credentialGeneration !== gate.generation) {
        return {
          credentialState: 'superseded',
          canChangePassword: false,
          nextStep: 'await_admin_reissue',
          organizationStatus,
          expiresAt: gate.expiresAt.toISOString(),
        };
      }

      if (gate.state === 'completed') {
        return {
          credentialState: 'completed',
          canChangePassword: false,
          nextStep:
            organizationStatus === 'provisioning' ? 'create_first_site' : 'workspace',
          organizationStatus,
          expiresAt: gate.expiresAt.toISOString(),
        };
      }
      if (gate.state === 'revoked') {
        return {
          credentialState: 'revoked',
          canChangePassword: false,
          nextStep: 'await_admin_reissue',
          organizationStatus,
          expiresAt: gate.expiresAt.toISOString(),
        };
      }
      const expired = gate.expiresAt.getTime() <= Date.now();
      const owned = gate.mutationStatus !== null &&
        (gate.mutationStatus !== 'rejected' || gate.mutationKind !== 'password_change');
      const resumable = owned && gate.mutationKind === 'password_change' &&
        gate.mutationId !== null && gate.mutationGeneration === gate.generation;
      const anchored = (gate.operationId !== null) !== (gate.staffOperationId !== null);
      return {
        credentialState: expired ? 'expired' : 'change_required',
        canChangePassword: !expired && !owned && anchored,
        nextStep: expired || !anchored
          ? 'await_admin_reissue'
          : resumable
            ? 'reconcile_password_change'
            : owned ? 'await_admin_reissue' : 'change_password',
        organizationStatus,
        expiresAt: gate.expiresAt.toISOString(),
      };
    });
  }

  /** Claim ownership, perform the atomic Admin update, then complete locally. */
  async changePassword(
    user: AuthenticatedUser,
    accessToken: string | null,
    body: unknown,
  ): Promise<PasswordChangeView> {
    requirePasswordSignIn(user);
    const { newPassword } = passwordChangeBody(body);
    if (accessToken === null) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'SESSION_REVOCATION_UNAVAILABLE',
        message: 'A current session is required to confirm revocation',
      });
    }

    const claim = await this.database.withIdentityWrite(user.id, async (tx) => {
      // Lock the identity gate before inspecting or claiming an Auth mutation.
      // The database transaction releases this lock before any provider call.
      const gate = await this.gates.read(tx, user.id, true);
      if (gate === null) throw conflict('PASSWORD_CHANGE_NOT_REQUIRED', 'No password change is required');
      if (gate.state === 'completed') throw conflict('PASSWORD_CHANGE_ALREADY_COMPLETED', 'The required password change was already completed');
      if (gate.state === 'revoked') throw conflict('CREDENTIAL_REVOKED', 'Credential access is revoked');
      if (user.credentialGeneration !== gate.generation) throw conflict('CREDENTIAL_SUPERSEDED', 'This credential has been replaced by an administrator');
      if (gate.expiresAt.getTime() <= Date.now()) throw conflict(PASSWORD_CHANGE_EXPIRED_CODE, 'The initial credential has expired; an administrator must reissue it');
      const operationId = this.operationAnchor(gate);

      const [eligibility] = await tx.execute<{ status: string }>(sql`
        SELECT private.credential_membership_eligibility(${user.id}::uuid, ${gate.organizationId}::uuid) AS status
      `);
      if (eligibility?.status !== 'eligible') {
        throw conflict('STAFF_NOT_ELIGIBLE', 'The active staff account is not eligible to complete onboarding');
      }
      if (gate.mutationStatus === 'pending' || gate.mutationStatus === 'unknown' || gate.mutationStatus === 'auth_updated') {
        // Another request (or a crashed worker) owns the provider call. Its
        // timeout/lease cannot prove that the call stopped, so this request
        // never replaces its password or mutation marker.
        throw new ServiceUnavailableException({ statusCode: 503, code: 'CREDENTIAL_RECONCILIATION_REQUIRED', message: 'Credential state could not be confirmed; an administrator must reconcile it' });
      }
      if (gate.mutationStatus !== null && gate.mutationStatus !== 'rejected') {
        throw new ServiceUnavailableException({ statusCode: 503, code: 'CREDENTIAL_RECONCILIATION_REQUIRED', message: 'Credential state could not be confirmed; an administrator must reconcile it' });
      }
      if (gate.mutationStatus !== null && gate.mutationKind !== 'password_change') {
        throw new ServiceUnavailableException({ statusCode: 503, code: 'CREDENTIAL_RECONCILIATION_REQUIRED', message: 'Credential state could not be confirmed; an administrator must reconcile it' });
      }
      const mutationId = randomUUID();
      if (!mutationId) throw new ServiceUnavailableException({ statusCode: 503, code: 'CREDENTIAL_RECONCILIATION_REQUIRED', message: 'Credential state could not be confirmed; an administrator must reconcile it' });
      await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${user.id}, true)`);
      await tx.update(credentialGates).set({
        mutationId, mutationKind: 'password_change', mutationStatus: 'pending',
        mutationGeneration: gate.generation, updatedAt: new Date(),
      }).where(and(
        eq(credentialGates.authUserId, user.id),
        eq(credentialGates.generation, gate.generation),
        sql`${credentialGates.mutationStatus} IS NULL OR ${credentialGates.mutationStatus} = 'rejected'`,
      ));
      return {
        gate,
        operationId,
        mutationId,
      };
    });
    // The durable identity claim serializes this call against every reissue.
    // A timeout leaves ownership unknown and cannot be released by a lease.
    const outcome = await this.authAdmin.setInitialCredential(
      user.id, newPassword, claim.gate.generation, claim.operationId, claim.mutationId,
    );
    await this.database.withIdentityWrite(user.id, async (tx) => {
      await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${user.id}, true)`);
      await tx.update(credentialGates).set({
        mutationStatus: outcome.kind === 'updated' ? 'auth_updated' : outcome.kind === 'unknown' ? 'unknown' : 'rejected',
        updatedAt: new Date(),
      }).where(and(
        eq(credentialGates.authUserId, user.id),
        eq(credentialGates.mutationId, claim.mutationId),
        eq(credentialGates.mutationStatus, 'pending'),
      ));
    });
    if (outcome.kind === 'unknown') {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'CREDENTIAL_RECONCILIATION_REQUIRED',
        message: 'The password change could not be confirmed; an administrator must reconcile it',
      });
    }
    if (outcome.kind === 'rejected') {
      throw new BadRequestException({
        statusCode: 400,
        code: 'PASSWORD_CHANGE_REJECTED',
        message: 'The provider refused the new password',
      });
    }

    // Admin PUT /users/:id commits the password, receipt and global session
    // revocation atomically. A second logout uses the session just revoked and
    // can fail with session_not_found. No logout error is evidence of success.
    return this.completePasswordChange(user, claim.gate, claim.mutationId);
  }

  /** Reconcile this identity's existing password mutation without any Auth write. */
  async resumePasswordChange(user: AuthenticatedUser): Promise<PasswordChangeView> {
    requirePasswordSignIn(user);
    const gate = await this.database.withIdentity(user.id, (tx) => this.gates.read(tx, user.id));
    this.assertResumable(user, gate);
    const operationId = this.operationAnchor(gate);
    const receipt = await this.authAdmin.findCredentialGeneration(user.id);
    if (receipt.kind !== 'found' || receipt.generation !== gate.generation ||
      receipt.operationId !== operationId || receipt.mutationId !== gate.mutationId) {
      throw new ServiceUnavailableException({ statusCode: 503, code: 'CREDENTIAL_RECONCILIATION_REQUIRED', message: 'The existing password update is unconfirmed; contact a Platform Admin' });
    }
    // Only this exact marker establishes that the Admin password transaction,
    // including revocation, committed. Absence never releases an in-flight write.
    return this.completePasswordChange(user, gate, gate.mutationId);
  }

  private operationAnchor(gate: CredentialGateRow): string {
    const { operationId, staffOperationId } = gate;
    const anchor = operationId ?? staffOperationId;
    if (anchor === null || (operationId !== null && staffOperationId !== null)) {
      throw new ServiceUnavailableException({ statusCode: 503, code: 'CREDENTIAL_RECONCILIATION_REQUIRED', message: 'Credential operation could not be confirmed' });
    }
    return anchor;
  }

  private assertResumable(
    user: AuthenticatedUser,
    gate: CredentialGateRow | null,
  ): asserts gate is CredentialGateRow & { readonly mutationId: string } {
    if (gate?.state === 'revoked') throw conflict('CREDENTIAL_REVOKED', 'Credential access is revoked');
    if (!gate || gate.authUserId !== user.id || gate.state !== 'change_required') throw conflict('PASSWORD_CHANGE_NOT_REQUIRED', 'No pending password change is available');
    if (gate.revokedAt !== null) throw conflict('CREDENTIAL_REVOKED', 'Credential access is revoked');
    if (user.credentialGeneration !== gate.generation) throw conflict('CREDENTIAL_SUPERSEDED', 'This credential has been replaced');
    if (gate.expiresAt.getTime() <= Date.now()) throw conflict(PASSWORD_CHANGE_EXPIRED_CODE, 'The initial credential has expired; an administrator must reissue it');
    if (gate.mutationKind !== 'password_change' || gate.mutationId === null ||
      gate.mutationGeneration !== gate.generation || !['pending', 'unknown', 'auth_updated'].includes(gate.mutationStatus ?? '')) {
      throw new ServiceUnavailableException({ statusCode: 503, code: 'CREDENTIAL_RECONCILIATION_REQUIRED', message: 'No recoverable password update could be confirmed' });
    }
  }

  private async completePasswordChange(user: AuthenticatedUser, expected: CredentialGateRow, mutationId: string): Promise<PasswordChangeView> {
    const sessionValidAfter = await this.database.withIdentityWrite(user.id, async (tx) => {
      const live = await this.gates.read(tx, user.id, true);
      this.assertResumable(user, live);
      if (live.generation !== expected.generation || live.organizationId !== expected.organizationId ||
        live.operationId !== expected.operationId || live.staffOperationId !== expected.staffOperationId || live.mutationId !== mutationId) {
        throw conflict('PASSWORD_CHANGE_NOT_APPLIED', 'The credential operation changed during reconciliation');
      }
      const now = new Date();
      const [eligibility] = await tx.execute<{ status: string }>(sql`
        SELECT private.credential_membership_eligibility(${user.id}::uuid, ${expected.organizationId}::uuid) AS status
      `);
      if (eligibility?.status !== 'eligible') return null;
      await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${user.id}, true)`);
      await tx.execute(sql`SELECT set_config('gymtrack.credential_mutation_id', ${mutationId}, true)`);
      if (live.mutationStatus !== 'auth_updated') {
        await tx.update(credentialGates).set({ mutationStatus: 'auth_updated', updatedAt: now }).where(and(
          eq(credentialGates.authUserId, user.id), eq(credentialGates.mutationId, mutationId),
          eq(credentialGates.generation, expected.generation),
          sql`${credentialGates.mutationStatus} IN ('pending', 'unknown')`,
        ));
      }
      const [updated] = await tx
        .update(credentialGates)
        .set({
          state: 'completed',
          completedAt: now,
          invalidBefore: now,
          mutationId: null,
          mutationKind: null,
          mutationStatus: null,
          mutationGeneration: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(credentialGates.authUserId, user.id),
            eq(credentialGates.generation, expected.generation),
            eq(credentialGates.mutationId, mutationId),
            eq(credentialGates.mutationStatus, 'auth_updated'),
            eq(credentialGates.state, 'change_required'),
            sql`${credentialGates.expiresAt} > now()`,
          ),
        )
        .returning({
          generation: credentialGates.generation,
          invalidBefore: credentialGates.invalidBefore,
        });
      if (!updated) return null;

      await this.audit.record(tx, {
        actorAuthUserId: user.id,
        eventType: 'credential.change_completed',
        organizationId: expected.organizationId,
        resourceType: 'credential_gate',
        resourceId: user.id,
        metadata: { generation: expected.generation, operationId: this.operationAnchor(expected), mutationId },
      });
      const cutoff = updated.invalidBefore instanceof Date ? updated.invalidBefore : now;
      return Math.floor(cutoff.getTime() / 1000);
    });

    if (sessionValidAfter === null) {
      // A concurrent change or an expiry won the race. The provider password
      // is set, so the caller re-reads the live state rather than assuming
      // success.
      throw conflict(
        'PASSWORD_CHANGE_NOT_APPLIED',
        'The password change could not be applied to the live gate',
      );
    }

    return { changed: true, sessionValidAfter };
  }
}
