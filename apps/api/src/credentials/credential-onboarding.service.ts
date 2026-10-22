import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CredentialGateService,
  PASSWORD_CHANGE_EXPIRED_CODE,
} from '../auth/credential-gate.service.js';
import { AuthAdminService } from '../auth-admin/auth-admin.service.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import { credentialGates } from '../database/schema/credential-gates.schema.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { isAcceptableNewPassword } from './temporary-password.js';

/**
 * The minimal onboarding read and the trusted password change (GYM-79).
 *
 * These are the only two authenticated routes reachable while a credential
 * gate is set. Both are server-derived:
 *
 *   - the status read projects the gate and the live Owner membership, and
 *     carries no credential, token, email or arbitrary tenant detail;
 *   - the change command claims durable identity-level mutation ownership,
 *     asks the provider to set the replacement, and clears the gate only after
 *     a known provider result and confirmed refresh-session revocation.
 *
 * The clear and session cutoff commit together after global refresh-session
 * revocation succeeds; `invalid_before` is an additional defence.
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
}

export function passwordChangeBody(body: unknown): { newPassword: string } {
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
      const gate = await this.gates.read(tx, user.id);
      if (gate === null) {
        return {
          credentialState: 'none',
          canChangePassword: false,
          nextStep: 'workspace',
          organizationStatus: null,
          expiresAt: null,
        };
      }

      const [membership] = await tx
        .select({ status: organizations.status })
        .from(staffMemberships)
        .innerJoin(organizations, eq(organizations.id, staffMemberships.organizationId))
        .where(
          and(
            eq(staffMemberships.organizationId, gate.organizationId),
            eq(staffMemberships.authUserId, user.id),
            eq(staffMemberships.role, 'owner'),
            isNull(staffMemberships.revokedAt),
          ),
        )
        .limit(1);
      const organizationStatus = membership?.status ?? null;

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
      return {
        credentialState: expired ? 'expired' : 'change_required',
        canChangePassword: !expired,
        nextStep: expired ? 'await_admin_reissue' : 'change_password',
        organizationStatus,
        expiresAt: gate.expiresAt.toISOString(),
      };
    });
  }

  /**
   * Set a replacement password and clear the gate.
   *
   * Ordering is the security contract:
   *   1. the gate is re-read live;
   *   2. the provider sets the password (outside every transaction);
 *   3. refresh-session revocation must also have a known success;
 *   4. only then does a compare-and-set on the generation, an unexpired
   *      window and the transaction-local self-change scope, and stores the
   *      `invalid_before` cutoff.
   */
  async changePassword(
    user: AuthenticatedUser,
    accessToken: string | null,
    body: unknown,
  ): Promise<PasswordChangeView> {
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
      if (gate.operationId === null) throw new ServiceUnavailableException({ statusCode: 503, code: 'CREDENTIAL_RECONCILIATION_REQUIRED', message: 'Credential state could not be confirmed; contact a Platform Admin' });

      const [eligibility] = await tx.execute<{ status: string }>(sql`
        SELECT private.credential_owner_eligibility(${user.id}::uuid, ${gate.organizationId}::uuid) AS status
      `);
      if (eligibility?.status !== 'eligible') {
        throw conflict('OWNER_NOT_ELIGIBLE', 'The active Owner account is not eligible to complete onboarding');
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
        operationId: gate.operationId,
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

    // A known global refresh-token revocation is required before clearing the
    // durable gate. Unknown revocation leaves the gate and mutation owner set.
    const signOut = await this.authAdmin.signOutGlobal(accessToken);
    if (signOut.kind !== 'signed_out') {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'SESSION_REVOCATION_UNCONFIRMED',
        message: 'The password changed, but session revocation is not confirmed; reconciliation is required',
      });
    }

    const completed = await this.database.withIdentityWrite(user.id, async (tx) => {
      const now = new Date();
      const [eligibility] = await tx.execute<{ status: string }>(sql`
        SELECT private.credential_owner_eligibility(${user.id}::uuid, ${claim.gate.organizationId}::uuid) AS status
      `);
      if (eligibility?.status !== 'eligible') return false;
      await tx.execute(sql`SELECT set_config('gymtrack.credential_change_self', ${user.id}, true)`);
      await tx.execute(sql`SELECT set_config('gymtrack.credential_mutation_id', ${claim.mutationId}, true)`);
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
            eq(credentialGates.generation, claim.gate.generation),
            eq(credentialGates.mutationId, claim.mutationId),
            eq(credentialGates.mutationStatus, 'auth_updated'),
            eq(credentialGates.state, 'change_required'),
            sql`${credentialGates.expiresAt} > now()`,
          ),
        )
        .returning({ generation: credentialGates.generation });
      if (!updated) return false;

      await this.audit.record(tx, {
        actorAuthUserId: user.id,
        eventType: 'credential.change_completed',
        organizationId: claim.gate.organizationId,
        resourceType: 'credential_gate',
        resourceId: user.id,
        metadata: { generation: claim.gate.generation },
      });
      return true;
    });

    if (!completed) {
      // A concurrent change or an expiry won the race. The provider password
      // is set, so the caller re-reads the live state rather than assuming
      // success.
      throw conflict(
        'PASSWORD_CHANGE_NOT_APPLIED',
        'The password change could not be applied to the live gate',
      );
    }

    return { changed: true };
  }
}
