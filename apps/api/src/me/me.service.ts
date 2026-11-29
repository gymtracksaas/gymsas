import { Injectable } from '@nestjs/common';
import { inArray, sql, type SQL } from 'drizzle-orm';

import { isGrantablePermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import {
  staffRolePermissions,
  type StaffRolePermissionKey,
} from '../database/schema/index.js';
import type {
  AuthenticatedUser,
  ContextOrganization,
  ContextSite,
  MeContextResponse,
  OrganizationStatus,
} from './me-context.types.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';

@Injectable()
export class MeService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly platformAdminService: PlatformAdminService,
    /**
     * Custom-role memberships are surfaced only while custom-role enforcement
     * is activated. With the default disabled state a custom membership is not
     * an operative access grant, so the workspace must not offer one — it stays
     * invisible exactly as an unrecognised role does today.
     */
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async getContext(user: AuthenticatedUser): Promise<MeContextResponse> {
    return this.databaseService.withIdentity(user.id, async (tx) => {
      const memberships = await this.findActiveMemberships(tx, user.id);
      const platformAdmin = await this.platformAdminService.isEligible(
        tx,
        user.id,
      );

      const customRoleIds = memberships
        .map((membership) => membership.custom_role_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      const permissionsByRole = await this.findRolePermissions(tx, customRoleIds);

      // Fail closed: only a recognised legacy role, or a custom role while
      // enforcement is activated, produces an organization context. Unknown
      // role values grant nothing — the membership is skipped, never coerced
      // to manager.
      const ownerOrganizations = memberships.filter((m) =>
        isOrganizationStatus(m.organization_status) && m.role === 'owner' && m.organization_status !== 'provisioning',
      );
      const assignedMemberships = memberships.filter((m) =>
        m.organization_status === 'active' &&
        (m.role === 'manager' || (legacyRoleOf(m.role) === null &&
          typeof m.custom_role_id === 'string' && typeof m.custom_role_name === 'string' &&
          this.rbacRollout.customRolesEnabled)),
      );
      const ownerSites = await this.findOrganizationSites(tx, ownerOrganizations.map((m) => m.organization_id));
      const assignedSites = await this.findAssignedSites(tx, assignedMemberships);
      const organizations: ContextOrganization[] = [];
      for (const membership of memberships) {
        if (!isOrganizationStatus(membership.organization_status)) continue;

        const legacyRole = legacyRoleOf(membership.role);
        const customRecognised =
          legacyRole === null &&
          typeof membership.custom_role_id === 'string' &&
          typeof membership.custom_role_name === 'string' &&
          this.rbacRollout.customRolesEnabled;

        if (legacyRole === null && !customRecognised) continue;

        if (legacyRole !== null) {
          organizations.push({
            id: membership.organization_id,
            name: membership.organization_name,
            role: legacyRole,
            status: membership.organization_status,
            sites: legacyRole === 'owner'
              ? ownerSites.get(membership.organization_id) ?? []
              : assignedSites.get(membership.membership_id) ?? [],
            cashPinRequired: false,
            hasCashPin: false,
          });
          continue;
        }

        const customRoleId = membership.custom_role_id as string;
        organizations.push({
          id: membership.organization_id,
          name: membership.organization_name,
          role: 'custom',
          status: membership.organization_status,
          sites:
            membership.organization_status === 'active'
              ? assignedSites.get(membership.membership_id) ?? []
              : [],
          cashPinRequired: false,
          hasCashPin: false,
          customRole: {
            id: customRoleId,
            name: membership.custom_role_name as string,
            // Effective grants only: the role's stored keys intersected with
            // this deployment's activated actions. A stored-but-disabled key
            // must never surface as a capability, or the web would offer a
            // control the API denies under the per-action rollout gate.
            permissions: (permissionsByRole.get(customRoleId) ?? [])
              .filter((key) => this.rbacRollout.isActionEnabled(key))
              .sort((a, b) => a.localeCompare(b)),
          },
        });
      }

      const cashPinStates = await this.findCashPinStates(
        tx,
        user.id,
        organizations.map((organization) => organization.id),
      );
      for (const organization of organizations) {
        const state = cashPinStates.get(organization.id);
        organization.cashPinRequired = state?.cashPinRequired ?? false;
        organization.hasCashPin = state?.hasCashPin ?? false;
      }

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
        m.custom_role_id AS custom_role_id,
        r.name AS custom_role_name,
        o.name AS organization_name,
        o.status AS organization_status
      FROM app.staff_memberships AS m
      JOIN app.organizations AS o ON o.id = m.organization_id
      LEFT JOIN app.staff_roles AS r ON r.id = m.custom_role_id
      WHERE m.auth_user_id = ${authUserId}
        AND m.revoked_at IS NULL
    `,
    );
  }

  /**
   * Granted catalogue keys per custom role. Stored keys are filtered through the
   * catalogue, so a hand-written or future row can never surface an unknown or
   * Owner-locked capability. Callers intersect the result with the rollout
   * state: only activated actions are effective, so a stored-but-disabled key
   * never reaches a client as a capability.
   */
  private async findRolePermissions(
    tx: DatabaseTransaction,
    roleIds: readonly string[],
  ): Promise<Map<string, StaffRolePermissionKey[]>> {
    // No custom roles means a real empty answer: return before touching the
    // database so a user without a custom membership never issues the query.
    if (roleIds.length === 0) return new Map();

    const byRole = new Map<string, StaffRolePermissionKey[]>(
      roleIds.map((id) => [id, []]),
    );
    const rows = await tx
      .select({
        staffRoleId: staffRolePermissions.staffRoleId,
        key: staffRolePermissions.permissionKey,
      })
      .from(staffRolePermissions)
      .where(inArray(staffRolePermissions.staffRoleId, [...roleIds]));
    for (const row of rows) {
      if (isGrantablePermissionKey(row.key)) byRole.get(row.staffRoleId)?.push(row.key);
    }
    return byRole;
  }

  private async findOrganizationSites(
    tx: DatabaseTransaction,
    organizationIds: string[],
  ): Promise<Map<string, ContextSite[]>> {
    if (organizationIds.length === 0) return new Map();
    const rows = await this.executeRows<SiteRow & { organization_id: string }>(tx, sql`
      SELECT s.organization_id, s.id, s.name, s.timezone
      FROM app.sites AS s
      WHERE s.organization_id IN (${sql.join(organizationIds.map((id) => sql`${id}`), sql`, `)})
      ORDER BY s.name ASC
    `);
    const result = new Map<string, ContextSite[]>();
    for (const row of rows) {
      const sites = result.get(row.organization_id) ?? [];
      sites.push(toContextSite(row));
      result.set(row.organization_id, sites);
    }
    return result;
  }

  private async findAssignedSites(
    tx: DatabaseTransaction,
    memberships: MembershipRow[],
  ): Promise<Map<string, ContextSite[]>> {
    if (memberships.length === 0) return new Map();
    const rows = await this.executeRows<SiteRow & { membership_id: string }>(tx, sql`
      SELECT a.staff_membership_id AS membership_id, s.id, s.name, s.timezone
      FROM app.site_assignments AS a
      JOIN app.sites AS s ON s.id = a.site_id
      WHERE a.revoked_at IS NULL
        AND (${sql.join(memberships.map((m) => sql`(a.staff_membership_id = ${m.membership_id} AND s.organization_id = ${m.organization_id})`), sql` OR `)})
      ORDER BY s.name ASC
    `);
    const result = new Map<string, ContextSite[]>();
    for (const row of rows) {
      const sites = result.get(row.membership_id) ?? [];
      sites.push(toContextSite(row));
      result.set(row.membership_id, sites);
    }
    return result;
  }

  private async findCashPinStates(
    tx: DatabaseTransaction,
    authUserId: string,
    organizationIds: string[],
  ): Promise<Map<string, { cashPinRequired: boolean; hasCashPin: boolean }>> {
    if (organizationIds.length === 0) return new Map();
    const scope = sql.join(organizationIds.map((id) => sql`(${id}::uuid)`), sql`, `);
    const rows = await this.executeRows<{
      organization_id: string;
      cash_pin_required: boolean;
      has_cash_pin: boolean;
    }>(tx, sql`
      SELECT o.organization_id,
        coalesce(s.cash_pin_required, false) AS cash_pin_required,
        EXISTS (
          SELECT 1
          FROM private.staff_cash_pins AS p
          WHERE p.organization_id = o.organization_id AND p.auth_user_id = ${authUserId}
        ) AS has_cash_pin
      FROM (VALUES ${scope}) AS o(organization_id)
      LEFT JOIN app.organization_cash_settings AS s
        ON s.organization_id = o.organization_id
    `);
    const result = new Map<string, { cashPinRequired: boolean; hasCashPin: boolean }>();
    for (const row of rows) {
      result.set(row.organization_id, {
        cashPinRequired: row.cash_pin_required === true,
        hasCashPin: row.has_cash_pin === true,
      });
    }
    return result;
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
  role: string | null;
  custom_role_id: string | null;
  custom_role_name: string | null;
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

function legacyRoleOf(value: string | null): 'owner' | 'manager' | null {
  return value === 'owner' || value === 'manager' ? value : null;
}

function isOrganizationStatus(value: string): value is OrganizationStatus {
  return (
    value === 'provisioning' || value === 'active' || value === 'suspended'
  );
}
