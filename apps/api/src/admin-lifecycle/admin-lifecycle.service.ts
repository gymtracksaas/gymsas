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

  async activate(user: AuthenticatedUser, organizationId: string) {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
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
        metadata: { previousStatus: organization.status, status: 'active' },
      });
      return updated;
    });
  }

  async suspend(user: AuthenticatedUser, organizationId: string) {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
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
        metadata: { previousStatus: 'active', status: 'suspended' },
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
