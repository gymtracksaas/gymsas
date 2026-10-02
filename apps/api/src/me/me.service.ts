import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import type {
  AuthenticatedUser,
  ContextSite,
  MeContextResponse,
  OrganizationStatus,
  StaffRole,
} from './me-context.types.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';

@Injectable()
export class MeService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly platformAdminService: PlatformAdminService,
  ) {}

  async getContext(user: AuthenticatedUser): Promise<MeContextResponse> {
    return this.databaseService.withIdentity(user.id, async (tx) => {
      const memberships = await this.findActiveMemberships(tx, user.id);
      const platformAdmin = await this.platformAdminService.isEligible(
        tx,
        user.id,
      );

      // Fail closed: only exact 'owner' | 'manager' rows produce an
      // organization context. Unknown role values grant nothing — the
      // membership is skipped, never coerced to manager.
      const recognized = memberships.filter(
        (
          membership,
        ): membership is MembershipRow & {
          role: StaffRole;
          organization_status: OrganizationStatus;
        } =>
          (membership.role === 'owner' || membership.role === 'manager') &&
          isOrganizationStatus(membership.organization_status),
      );

      const organizations = await Promise.all(
        recognized.map(async (membership) => {
          const role: StaffRole = membership.role;
          let sites: ContextSite[] = [];
          if (role === 'owner' && membership.organization_status !== 'provisioning') {
            // Provisioning owners need the organization/status to render the
            // awaiting-activation state, not operational site choices.
            sites = await this.findOrganizationSites(tx, membership.organization_id);
          } else if (
            role === 'manager' &&
            membership.organization_status === 'active'
          ) {
            sites = await this.findAssignedSites(
              tx,
              membership.membership_id,
              membership.organization_id,
            );
          }
          return {
            id: membership.organization_id,
            name: membership.organization_name,
            role,
            status: membership.organization_status,
            sites,
          };
        }),
      );

      organizations.sort((a, b) => a.name.localeCompare(b.name));

      return {
        user:
          user.email != null && user.email !== ''
            ? { id: user.id, email: user.email }
            : { id: user.id },
        organizations,
        platformAdmin,
      };
    });
  }

  private async findActiveMemberships(
    tx: DatabaseTransaction,
    authUserId: string,
  ): Promise<MembershipRow[]> {
    return this.executeRows<MembershipRow>(
      tx,
      sql`
      SELECT
        m.id AS membership_id,
        m.organization_id AS organization_id,
        m.role AS role,
        o.name AS organization_name,
        o.status AS organization_status
      FROM app.staff_memberships AS m
      JOIN app.organizations AS o ON o.id = m.organization_id
      WHERE m.auth_user_id = ${authUserId}
        AND m.revoked_at IS NULL
    `,
    );
  }

  private async findOrganizationSites(
    tx: DatabaseTransaction,
    organizationId: string,
  ): Promise<ContextSite[]> {
    const rows = await this.executeRows<SiteRow>(
      tx,
      sql`
      SELECT s.id AS id, s.name AS name, s.timezone AS timezone
      FROM app.sites AS s
      WHERE s.organization_id = ${organizationId}
      ORDER BY s.name ASC
    `,
    );
    return rows.map(toContextSite);
  }

  private async findAssignedSites(
    tx: DatabaseTransaction,
    membershipId: string,
    organizationId: string,
  ): Promise<ContextSite[]> {
    const rows = await this.executeRows<SiteRow>(
      tx,
      sql`
      SELECT s.id AS id, s.name AS name, s.timezone AS timezone
      FROM app.site_assignments AS a
      JOIN app.sites AS s ON s.id = a.site_id
      WHERE a.staff_membership_id = ${membershipId}
        AND a.revoked_at IS NULL
        AND s.organization_id = ${organizationId}
      ORDER BY s.name ASC
    `,
    );
    return rows.map(toContextSite);
  }

  private async executeRows<T>(
    tx: DatabaseTransaction,
    query: SQL,
  ): Promise<T[]> {
    return (await tx.execute(query)) as unknown as T[];
  }
}

type MembershipRow = {
  membership_id: string;
  organization_id: string;
  role: string;
  organization_name: string;
  organization_status: string;
};

type SiteRow = {
  id: string;
  name: string;
  timezone: string;
};

function toContextSite(row: SiteRow): ContextSite {
  return { id: row.id, name: row.name, timezone: row.timezone };
}

function isOrganizationStatus(value: string): value is OrganizationStatus {
  return (
    value === 'provisioning' || value === 'active' || value === 'suspended'
  );
}
