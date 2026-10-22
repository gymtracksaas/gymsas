import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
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
 *   - the change command validates the replacement password, asks the provider
 *     to set it, and only then clears the gate. A provider success that is not
 *     KNOWN never clears the gate.
 *
 * The clear and the session cutoff commit together. The API then revokes the
 * provider's refresh sessions best-effort; `invalid_before` is the
 * authoritative defence, so an unknown revocation cannot unlock a session.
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

    const gate = await this.database.withIdentity(user.id, (tx) =>
      this.gates.read(tx, user.id),
    );
    if (gate === null) {
      throw conflict('PASSWORD_CHANGE_NOT_REQUIRED', 'No password change is required');
    }
    if (gate.state === 'completed') {
      throw conflict(
        'PASSWORD_CHANGE_ALREADY_COMPLETED',
        'The required password change was already completed',
      );
    }
    if (gate.state === 'revoked') {
      throw conflict('CREDENTIAL_REVOKED', 'Credential access is revoked');
    }
    if (user.credentialGeneration !== gate.generation) {
      throw conflict('CREDENTIAL_SUPERSEDED', 'This credential has been replaced by an administrator');
    }
    if (gate.expiresAt.getTime() <= Date.now()) {
      throw conflict(
        PASSWORD_CHANGE_EXPIRED_CODE,
        'The initial credential has expired; an administrator must reissue it',
      );
    }
    if (accessToken === null) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'SESSION_REVOCATION_UNAVAILABLE',
        message: 'The password change could not be confirmed; try again',
      });
    }
    if (gate.operationId === null) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'CREDENTIAL_RECONCILIATION_REQUIRED',
        message: 'Credential state could not be confirmed; contact a Platform Admin',
      });
    }

    // Carry the current generation into the same Auth write as the password.
    // If an Admin rotation races this remote call, the provider-side marker
    // and password move together; an out-of-order old write leaves a stale
    // generation that the live JWT gate refuses and an Admin can rotate again.
    const outcome = await this.authAdmin.setInitialCredential(
      user.id,
      newPassword,
      gate.generation,
      gate.operationId,
    );
    if (outcome.kind === 'unknown') {
      // The provider may or may not have accepted the password. The gate stays
      // set; the same command is safe to retry.
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'PASSWORD_CHANGE_UNCONFIRMED',
        message: 'The password change could not be confirmed; try again',
      });
    }
    if (outcome.kind === 'rejected') {
      throw new BadRequestException({
        statusCode: 400,
        code: 'PASSWORD_CHANGE_REJECTED',
        message: 'The provider refused the new password',
      });
    }

    // Provider password updates do not promise session revocation. Require a
    // known global refresh-token revocation before clearing the durable gate.
    const signOut = await this.authAdmin.signOutGlobal(accessToken);
    if (signOut.kind !== 'signed_out') {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'SESSION_REVOCATION_UNCONFIRMED',
        message: 'The password changed, but session revocation is not confirmed; try again',
      });
    }

    const completed = await this.database.withIdentityWrite(user.id, async (tx) => {
      await tx.execute(
        sql`SELECT set_config('gymtrack.credential_change_self', ${user.id}, true)`,
      );
      const now = new Date();
      const [updated] = await tx
        .update(credentialGates)
        .set({
          state: 'completed',
          completedAt: now,
          invalidBefore: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(credentialGates.authUserId, user.id),
            eq(credentialGates.generation, gate.generation),
            eq(credentialGates.state, 'change_required'),
            sql`${credentialGates.expiresAt} > now()`,
          ),
        )
        .returning({ generation: credentialGates.generation });
      if (!updated) return false;

      await this.audit.record(tx, {
        actorAuthUserId: user.id,
        eventType: 'credential.change_completed',
        organizationId: gate.organizationId,
        resourceType: 'credential_gate',
        resourceId: user.id,
        metadata: { generation: gate.generation },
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
