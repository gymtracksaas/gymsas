import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { lockOrganizationForAdminWrite } from '../admin-provisioning/organization-write-lock.js';
import { organizationReadiness } from '../admin-provisioning/organization-readiness.js';
import { PlatformAdminDenied, PlatformAdminService } from '../platform-admin/platform-admin.service.js';

function validateUuid(value: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new BadRequestException('Invalid organization identifier');
}

const MAX_LIFECYCLE_TEXT = 500;
const UNSAFE_LIFECYCLE_CHARACTER = /[\0\p{Cs}]/u;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function suspensionReason(raw: unknown): string {
  if (!isPlainRecord(raw))
    throw new BadRequestException('A suspension reason is required');
  if (Object.keys(raw).some((key) => key !== 'reason'))
    throw new BadRequestException('Suspension request accepts only a reason');
  if (!Object.hasOwn(raw, 'reason') || typeof raw.reason !== 'string')
    throw new BadRequestException('A suspension reason is required');
  if (UNSAFE_LIFECYCLE_CHARACTER.test(raw.reason))
    throw new BadRequestException('Invalid suspension reason');
  const reason = raw.reason.trim();
  if (reason.length === 0)
    throw new BadRequestException('A suspension reason is required');
  if (reason.length > MAX_LIFECYCLE_TEXT)
    throw new BadRequestException(
      'Suspension reason must be 500 characters or fewer',
    );
  return reason;
}

function activationNote(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainRecord(raw))
    throw new BadRequestException('Invalid activation request');
  if (Object.keys(raw).some((key) => key !== 'note'))
    throw new BadRequestException('Activation request accepts only a note');
  if (!Object.hasOwn(raw, 'note') || raw.note === undefined) return undefined;
  if (typeof raw.note !== 'string')
    throw new BadRequestException('Activation note must be text');
  if (UNSAFE_LIFECYCLE_CHARACTER.test(raw.note))
    throw new BadRequestException('Invalid activation note');
  const note = raw.note.trim();
  if (note.length > MAX_LIFECYCLE_TEXT)
    throw new BadRequestException(
      'Activation note must be 500 characters or fewer',
    );
  return note.length === 0 ? undefined : note;
}

@Injectable()
export class AdminLifecycleService {
  constructor(
    database: DatabaseService,
    private readonly audit: AdminAuditService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async getReadiness(user: AuthenticatedUser, organizationId: string) {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
      const [organization] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.id, organizationId));
      if (!organization) throw new NotFoundException('Organization not found');

      const readiness = await this.countReadiness(tx, organizationId);
      return organizationReadiness(readiness.siteCount, readiness.activeOwnerCount);
    });
  }

  async activate(
    user: AuthenticatedUser,
    organizationId: string,
    rawInput?: unknown,
  ) {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
      const note = activationNote(rawInput);
      const organization = await lockOrganizationForAdminWrite(tx, organizationId);
      if (!organization) throw new NotFoundException('Organization not found');
      if (organization.status !== 'provisioning' && organization.status !== 'suspended')
        throw new ConflictException('Only provisioning or suspended organizations can be activated');

      const readiness = await this.countReadiness(tx, organizationId);
      if (readiness.siteCount < 1)
        throw new ConflictException('Organization requires at least one site');
      if (readiness.activeOwnerCount !== 1)
        throw new ConflictException('Organization requires exactly one active Owner');

      const [updated] = await tx
        .update(organizations)
        .set({ status: 'active', updatedAt: new Date() })
        .where(and(eq(organizations.id, organizationId), eq(organizations.status, organization.status)))
        .returning();
      if (!updated) throw new ConflictException('Organization lifecycle state changed');
      await this.audit.record(tx, {
        actorAuthUserId: user.id,
        eventType: 'organization.activated',
        organizationId,
        resourceType: 'organization',
        resourceId: organizationId,
        metadata: {
          previousStatus: organization.status,
          status: 'active',
          ...(note === undefined ? {} : { note }),
        },
      });
      return updated;
    });
  }

  async suspend(
    user: AuthenticatedUser,
    organizationId: string,
    rawInput?: unknown,
  ) {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
      const reason = suspensionReason(rawInput);
      const organization = await lockOrganizationForAdminWrite(tx, organizationId);
      if (!organization) throw new NotFoundException('Organization not found');
      if (organization.status !== 'active')
        throw new ConflictException('Only active organizations can be suspended');

      const [updated] = await tx
        .update(organizations)
        .set({ status: 'suspended', updatedAt: new Date() })
        .where(and(eq(organizations.id, organizationId), eq(organizations.status, 'active')))
        .returning();
      if (!updated) throw new ConflictException('Organization lifecycle state changed');
      await this.audit.record(tx, {
        actorAuthUserId: user.id,
        eventType: 'organization.suspended',
        organizationId,
        resourceType: 'organization',
        resourceId: organizationId,
        metadata: {
          previousStatus: 'active',
          status: 'suspended',
          reason,
        },
      });
      return updated;
    });
  }

  private async countReadiness(tx: DatabaseTransaction, organizationId: string) {
    await tx.execute(sql`
      SELECT set_config('gymtrack.admin_readiness_organization_id', ${organizationId}, true)
    `);
    const [row] = await tx.execute(sql`
      SELECT
        (SELECT count(*)::int FROM app.sites WHERE organization_id = ${organizationId}) AS "siteCount",
        (SELECT count(*)::int FROM app.staff_memberships
          WHERE organization_id = ${organizationId}
            AND role = 'owner' AND revoked_at IS NULL) AS "activeOwnerCount"
    `);
    return {
      siteCount: Number(row?.['siteCount'] ?? 0),
      activeOwnerCount: Number(row?.['activeOwnerCount'] ?? 0),
    };
  }
}
