import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { DatabaseService } from '../database/database.service.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { acquireOrganizationMutex } from '../admin-provisioning/organization-write-lock.js';
import { PlatformAdminDenied, PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { staffInvitations } from './owner-invitations.schema.js';


function validateUuid(value: string): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new BadRequestException('Invalid identifier');
  }
}

export function normalizeInvitationEmail(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('Invalid email');
  const normalized = value.trim().toLowerCase();
  const separator = normalized.indexOf('@');
  const domain = separator >= 0 ? normalized.slice(separator + 1) : '';
  const domainDot = domain.indexOf('.');
  let containsWhitespace = false;
  for (const character of normalized) {
    if (character.trim().length === 0) {
      containsWhitespace = true;
      break;
    }
  }

  if (
    normalized.length > 255 ||
    containsWhitespace ||
    separator <= 0 ||
    separator !== normalized.lastIndexOf('@') ||
    domain.length === 0 ||
    domainDot <= 0 ||
    domain.endsWith('.')
  ) {
    throw new BadRequestException('Invalid email');
  }
  return normalized;
}

export function isPendingInvitation(row: {
  consumedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date;
}, now: Date): boolean {
  return row.consumedAt === null && row.revokedAt === null && row.expiresAt > now;
}

@Injectable()
export class OwnerInvitationsService {
  constructor(
    database: DatabaseService,
    private readonly audit: AdminAuditService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async listPending(user: AuthenticatedUser, organizationId: string) {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
      const now = new Date();
      const [organization] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.id, organizationId));
      if (!organization) throw new NotFoundException('Organization not found');

      const rows = await tx
        .select({
          id: staffInvitations.id,
          targetEmail: staffInvitations.targetEmail,
          targetRole: staffInvitations.targetRole,
          expiresAt: staffInvitations.expiresAt,
          createdAt: staffInvitations.createdAt,
        })
        .from(staffInvitations)
        .where(
          and(
            eq(staffInvitations.organizationId, organizationId),
            eq(staffInvitations.targetRole, 'owner'),
            isNull(staffInvitations.consumedAt),
            isNull(staffInvitations.revokedAt),
            gt(staffInvitations.expiresAt, now),
          ),
        )
        .limit(1);
      return rows;
    });
  }

  async issueOrReplace(user: AuthenticatedUser, _organizationId: string, _body: unknown) {
    await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
    });
    throw new GoneException({
      code: 'LEGACY_INVITATION_ISSUANCE_RETIRED',
      message: 'Use approved application provisioning to onboard an Owner',
    });
  }

  async revoke(user: AuthenticatedUser, invitationId: string) {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(invitationId);
      const [initial] = await tx
        .select({
          id: staffInvitations.id,
          organizationId: staffInvitations.organizationId,
        })
        .from(staffInvitations)
        .where(eq(staffInvitations.id, invitationId));
      if (!initial) throw new NotFoundException('Invitation not found');

      await acquireOrganizationMutex(tx, initial.organizationId);
      const [row] = await tx
        .select()
        .from(staffInvitations)
        .where(eq(staffInvitations.id, invitationId))
        .for('update');
      if (!row) throw new NotFoundException('Invitation not found');

      const now = new Date();
      if (!isPendingInvitation(row, now)) {
        throw new ConflictException('Invitation is not pending');
      }

      await tx
        .update(staffInvitations)
        .set({ revokedAt: now, updatedAt: now })
        .where(eq(staffInvitations.id, invitationId));
      await this.audit.record(tx, {
        actorAuthUserId: user.id,
        eventType: 'owner_invitation.revoked',
        organizationId: row.organizationId,
        resourceType: 'staff_invitation',
        resourceId: row.id,
      });
      return { id: row.id, revokedAt: now };
    });
  }
}
