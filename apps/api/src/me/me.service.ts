import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

import { DatabaseService } from '../database/database.service.js';
import type {
  AuthenticatedUser,
  ContextSite,
  MeContextResponse,
  StaffRole,
} from './me-context.types.js';

/**
 * Live user access context for GET /v1/me/context.
 *
 * Identity comes exclusively from the verified JWT (request.user.id via
 * Agent 2's CurrentUser() decorator). Role/org/site are NEVER taken from
 * token metadata, query params, or body — they are resolved here from
 * server-side relationships on every request.
 *
 * INTEGRATION (reconciled on feat/auth-role-dashboard-wave1 with Agent 1):
 * - `app.staff_memberships(auth_user_id uuid, organization_id uuid,
 *   role text, revoked_at timestamptz NULL)`; active = revoked_at IS NULL.
 * - `app.sites(id uuid, organization_id uuid, name, timezone NOT NULL)`.
 * - `app.site_assignments(staff_membership_id uuid, site_id uuid,
 *   revoked_at timestamptz NULL)`; active = revoked_at IS NULL.
 * - Organizations live in canonical `app.organizations(id, name)` — the
 *   Wave 1 forward migration (20260930120000) moves them out of
 *   `app_private`/`public`. NEVER query app_private as canonical here.
 * - One active membership per (auth_user_id, organization_id).
 * All table/column names are centralized in the queries below so the
 * orchestrator/Agent 6 can realign them with Agent 1's Drizzle exports.
 * Raw SQL via `db.execute(sql...)` is used deliberately so this module
 * compiles standalone without Agent 1's TS table files.
 */
@Injectable()
export class MeService {
  constructor(private readonly databaseService: DatabaseService) {}

  async getContext(user: AuthenticatedUser): Promise<MeContextResponse> {
    const memberships = await this.findActiveMemberships(user.id);

    // Fail closed: only exact 'owner' | 'manager' rows produce an
    // organization context. Unknown role values grant nothing — the
    // membership is skipped, never coerced to manager.
    const recognized = memberships.filter(
      (membership): membership is MembershipRow & { role: StaffRole } =>
        membership.role === 'owner' || membership.role === 'manager',
    );

    const organizations = await Promise.all(
      recognized.map(async (membership) => {
        const role: StaffRole = membership.role;
        const sites: ContextSite[] =
          role === 'owner'
            ? await this.findOrganizationSites(membership.organization_id)
            : await this.findAssignedSites(
                membership.membership_id,
                membership.organization_id,
              );
        return {
          id: membership.organization_id,
          name: membership.organization_name,
          role,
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
    };
  }

  private async findActiveMemberships(
    authUserId: string,
  ): Promise<MembershipRow[]> {
    return this.executeRows<MembershipRow>(sql`
      SELECT
        m.id AS membership_id,
        m.organization_id AS organization_id,
        m.role AS role,
        o.name AS organization_name
      FROM app.staff_memberships AS m
      JOIN app.organizations AS o ON o.id = m.organization_id
      WHERE m.auth_user_id = ${authUserId}
        AND m.revoked_at IS NULL
    `);
  }

  private async findOrganizationSites(
    organizationId: string,
  ): Promise<ContextSite[]> {
    const rows = await this.executeRows<SiteRow>(sql`
      SELECT s.id AS id, s.name AS name, s.timezone AS timezone
      FROM app.sites AS s
      WHERE s.organization_id = ${organizationId}
      ORDER BY s.name ASC
    `);
    return rows.map(toContextSite);
  }

  private async findAssignedSites(
    membershipId: string,
    organizationId: string,
  ): Promise<ContextSite[]> {
    const rows = await this.executeRows<SiteRow>(sql`
      SELECT s.id AS id, s.name AS name, s.timezone AS timezone
      FROM app.site_assignments AS a
      JOIN app.sites AS s ON s.id = a.site_id
      WHERE a.staff_membership_id = ${membershipId}
        AND a.revoked_at IS NULL
        AND s.organization_id = ${organizationId}
      ORDER BY s.name ASC
    `);
    return rows.map(toContextSite);
  }

  /**
   * Structural call into the drizzle postgres-js client. Cast through
   * unknown so this module does not hard-depend on Agent 1's schema types.
   */
  private async executeRows<T>(query: SQL): Promise<T[]> {
    const db = this.databaseService.db as unknown as {
      execute: (query: SQL) => Promise<T[]>;
    };
    return db.execute(query);
  }
}

type MembershipRow = {
  membership_id: string;
  organization_id: string;
  role: string;
  organization_name: string;
};

type SiteRow = {
  id: string;
  name: string;
  timezone: string;
};

function toContextSite(row: SiteRow): ContextSite {
  return { id: row.id, name: row.name, timezone: row.timezone };
}
