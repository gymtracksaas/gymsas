import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { acquireOrganizationMutex } from '../admin-provisioning/organization-write-lock.js';
import { staffInvitations } from './owner-invitations.schema.js';

const INVITATION_TTL_MS = 72 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;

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

function pgCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error)
    return String(error.code);
  if (error && typeof error === 'object' && 'cause' in error)
    return pgCode(error.cause);
  return undefined;
}

@Injectable()
export class OwnerInvitationsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AdminAuditService,
  ) {}

  async listPending(authUserId: string, organizationId: string) {
    validateUuid(organizationId);
    return this.database.withIdentity(authUserId, async (tx) => {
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

  async issueOrReplace(authUserId: string, organizationId: string, body: unknown) {
    validateUuid(organizationId);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid request body');
    }
    const input = body as Record<string, unknown>;
    if (Object.keys(input).length !== 1 || !('email' in input)) {
      throw new BadRequestException('Only email is supported');
    }
    const targetEmail = normalizeInvitationEmail(input.email);

    const rawToken = randomBytes(TOKEN_BYTES).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

    try {
      const invitation = await this.database.withIdentityWrite(authUserId, async (tx) => {
        await acquireOrganizationMutex(tx, organizationId);
        const [organization] = await tx
          .select({ id: organizations.id, status: organizations.status })
          .from(organizations)
          .where(eq(organizations.id, organizationId));
        if (!organization) throw new NotFoundException('Organization not found');
        if (organization.status !== 'provisioning') {
          throw new ConflictException('Organization is not awaiting its first Owner');
        }

        await tx.execute(sql`
          SELECT set_config('gymtrack.admin_readiness_organization_id', ${organizationId}, true)
        `);
        const [activeOwner] = await tx
          .select({ id: staffMemberships.id })
          .from(staffMemberships)
          .where(
            and(
              eq(staffMemberships.organizationId, organizationId),
              eq(staffMemberships.role, 'owner'),
              isNull(staffMemberships.revokedAt),
            ),
          )
          .limit(1);
        if (activeOwner) throw new ConflictException('Organization already has an active Owner');

        const replaced = await tx
          .update(staffInvitations)
          .set({ revokedAt: now, updatedAt: now })
          .where(
            and(
              eq(staffInvitations.organizationId, organizationId),
              eq(staffInvitations.targetRole, 'owner'),
              isNull(staffInvitations.consumedAt),
              isNull(staffInvitations.revokedAt),
            ),
          )
          .returning({ id: staffInvitations.id });

        const [row] = await tx
          .insert(staffInvitations)
          .values({
            organizationId,
            targetEmail,
            targetRole: 'owner',
            tokenHash,
            issuedByAuthUserId: authUserId,
            expiresAt,
            createdAt: now,
            updatedAt: now,
          })
          .returning({
            id: staffInvitations.id,
            targetEmail: staffInvitations.targetEmail,
            targetRole: staffInvitations.targetRole,
            expiresAt: staffInvitations.expiresAt,
            createdAt: staffInvitations.createdAt,
          });

        await this.audit.record(tx, {
          actorAuthUserId: authUserId,
          eventType: replaced.length ? 'owner_invitation.replaced' : 'owner_invitation.issued',
          organizationId,
          resourceType: 'staff_invitation',
          resourceId: row.id,
          metadata: { replacedCount: replaced.length },
        });
        return row;
      });

      return { ...invitation, token: rawToken };
    } catch (error) {
      if (pgCode(error) === '23505') {
        throw new ConflictException('An active Owner or invitation already exists');
      }
      throw error;
    }
  }

  async revoke(authUserId: string, invitationId: string) {
    validateUuid(invitationId);
    return this.database.withIdentityWrite(authUserId, async (tx) => {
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
        actorAuthUserId: authUserId,
        eventType: 'owner_invitation.revoked',
        organizationId: row.organizationId,
        resourceType: 'staff_invitation',
        resourceId: row.id,
      });
      return { id: row.id, revokedAt: now };
    });
  }
}
