import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { acquireOrganizationMutex } from '../admin-provisioning/organization-write-lock.js';
import { normalizeInvitationEmail } from './owner-invitations.service.js';
import { staffInvitations } from './owner-invitations.schema.js';
import {
  CurrentAuthAccountService,
  type CurrentAuthAccount,
} from './current-auth-account.service.js';

type VerifiedInvitee = CurrentAuthAccount & { confirmed: true };

function invalidInvitation(): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    code: 'INVITATION_INVALID',
    message: 'This invitation is no longer valid',
  });
}

function accountUnconfirmed(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: 'ACCOUNT_UNCONFIRMED',
    message: 'Confirm your account email before accepting this invitation',
  });
}

function pgCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error)
    return String(error.code);
  if (error && typeof error === 'object' && 'cause' in error)
    return pgCode(error.cause);
  return undefined;
}

function parseToken(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw invalidInvitation();
  }
  return value;
}

function digestToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function verifyConfirmedAccount(account: CurrentAuthAccount): VerifiedInvitee {
  if (!account.confirmed) throw accountUnconfirmed();
  return account as VerifiedInvitee;
}

@Injectable()
export class OwnerInvitationAcceptanceService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authAccount: CurrentAuthAccountService,
    private readonly audit: AdminAuditService,
  ) {}

  private async verifyAccount(bearerToken: string, authUserId: string) {
    return verifyConfirmedAccount(
      await this.authAccount.getCurrentAccount(bearerToken, authUserId),
    );
  }

  private async setInviteIdentity(
    tx: DatabaseTransaction,
    account: VerifiedInvitee,
    tokenHash: string,
  ) {
    const normalizedEmail = normalizeInvitationEmail(account.email);
    await tx.execute(sql`SELECT
        set_config('gymtrack.auth_email', ${normalizedEmail}, true),
        set_config('gymtrack.invitation_token_hash', ${tokenHash}, true)`);
  }

  private async setInvitationOrganization(tx: DatabaseTransaction, organizationId: string) {
    await tx.execute(sql`SELECT set_config('gymtrack.invitation_organization_id', ${organizationId}, true)`);
  }


  async resolve(bearerToken: string, authUserId: string, rawToken: unknown) {
    const account = await this.verifyAccount(bearerToken, authUserId);
    const tokenHash = digestToken(parseToken(rawToken));
    return this.database.withIdentity(authUserId, async (tx) => {
      await this.setInviteIdentity(tx, account, tokenHash);
      const [invitation] = await tx
        .select({
          id: staffInvitations.id,
          organizationId: staffInvitations.organizationId,
          targetEmail: staffInvitations.targetEmail,
          targetRole: staffInvitations.targetRole,
          expiresAt: staffInvitations.expiresAt,
          consumedAt: staffInvitations.consumedAt,
          revokedAt: staffInvitations.revokedAt,
        })
        .from(staffInvitations)
        .where(eq(staffInvitations.tokenHash, tokenHash))
        .limit(1);
      if (!invitation || !this.isPending(invitation)) throw invalidInvitation();

      await this.setInvitationOrganization(tx, invitation.organizationId);

      const [organization] = await tx
        .select({ id: organizations.id, name: organizations.name, status: organizations.status })
        .from(organizations)
        .where(eq(organizations.id, invitation.organizationId))
        .limit(1);
      if (!organization || organization.status !== 'provisioning') {
        throw invalidInvitation();
      }

      return {
        organization,
        targetEmail: invitation.targetEmail,
        targetRole: 'owner' as const,
        expiresAt: invitation.expiresAt,
      };
    });
  }

  async accept(bearerToken: string, authUserId: string, rawToken: unknown) {
    const account = await this.verifyAccount(bearerToken, authUserId);
    const tokenHash = digestToken(parseToken(rawToken));

    try {
      return await this.database.withIdentityWrite(authUserId, async (tx) => {
        await this.setInviteIdentity(tx, account, tokenHash);
        const [initial] = await tx
          .select({
            id: staffInvitations.id,
            organizationId: staffInvitations.organizationId,
          })
          .from(staffInvitations)
          .where(eq(staffInvitations.tokenHash, tokenHash))
          .limit(1);
        if (!initial) throw invalidInvitation();

        // Invitation issue/revoke and organization lifecycle changes take
        // this same mutex before touching their own rows. Do not lock the org
        // row here: an invitee has no organization UPDATE privilege.
        await acquireOrganizationMutex(tx, initial.organizationId);
        const [invitation] = await tx
          .select()
          .from(staffInvitations)
          .where(eq(staffInvitations.id, initial.id))
          .for('update');
        if (!invitation || !this.isPending(invitation)) throw invalidInvitation();
        if (
          invitation.targetRole !== 'owner' ||
          invitation.targetEmail !== account.email
        ) {
          throw invalidInvitation();
        }

        await this.setInvitationOrganization(tx, invitation.organizationId);

        const [organization] = await tx
          .select({ id: organizations.id, status: organizations.status })
          .from(organizations)
          .where(eq(organizations.id, invitation.organizationId))
          .limit(1);
        if (!organization || organization.status !== 'provisioning') {
          throw invalidInvitation();
        }

        const [activeOwner] = await tx
          .select({ id: staffMemberships.id })
          .from(staffMemberships)
          .where(
            and(
              eq(staffMemberships.organizationId, invitation.organizationId),
              eq(staffMemberships.role, 'owner'),
              isNull(staffMemberships.revokedAt),
            ),
          )
          .limit(1);
        if (activeOwner) throw invalidInvitation();

        const now = new Date();
        const verifiedEmail = normalizeInvitationEmail(account.email);
        const [membership] = await tx.execute(sql`
          INSERT INTO app.staff_memberships (organization_id, auth_user_id, role, contact_email)
          VALUES (${invitation.organizationId}, ${authUserId}, 'owner', ${verifiedEmail})
          RETURNING id, organization_id AS "organizationId"
        `) as unknown as Array<{ id: string; organizationId: string }>;
        if (!membership) throw invalidInvitation();

        const [consumed] = await tx
          .update(staffInvitations)
          .set({ consumedAt: now, updatedAt: now })
          .where(
            and(
              eq(staffInvitations.id, invitation.id),
              isNull(staffInvitations.consumedAt),
              isNull(staffInvitations.revokedAt),
              gt(staffInvitations.expiresAt, now),
            ),
          )
          .returning({ id: staffInvitations.id });
        if (!consumed) throw invalidInvitation();

        await this.audit.record(tx, {
          actorAuthUserId: authUserId,
          eventType: 'owner_invitation.accepted',
          organizationId: invitation.organizationId,
          resourceType: 'staff_membership',
          resourceId: membership.id,
          metadata: { invitationId: invitation.id },
        });

        return {
          organizationId: invitation.organizationId,
          membershipId: membership.id,
          role: 'owner' as const,
        };
      });
    } catch (error) {
      // The unique partial active-Owner index is the final concurrency guard.
      // A duplicate membership rolls back invitation consumption and audit.
      if (pgCode(error) === '23505') throw invalidInvitation();
      throw error;
    }
  }

  private isPending(invitation: {
    targetRole?: string;
    expiresAt: Date;
    consumedAt: Date | null;
    revokedAt: Date | null;
  }): boolean {
    return invitation.targetRole === 'owner'
      && invitation.consumedAt === null
      && invitation.revokedAt === null
      && invitation.expiresAt > new Date();
  }
}
