import { HttpException, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { isImplementedAction } from '../authorization/implemented-actions.js';
import {
  PERMISSION_CATALOG_VERSION,
  permissionCatalog,
} from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type { DatabaseTransaction, IdentityReadBudget } from '../database/database.service.js';
import {
  staffRolePermissions,
  staffRoles,
} from '../database/schema/staff-roles.schema.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, readCustomerScope, resolveScope } from '../customer-domain/scope/customer-scope.js';
import type {
  StaffRoleDefinition,
  StaffRoleDetail,
  StaffRoleListResponse,
  StaffRolePermission,
  StaffRolePermissionCatalog,
} from './staff-roles.contracts.js';
import {
  permissionGroupLabel,
  permissionMetadataFor,
  permissionMetadataKeys,
  permissionRequirementFor,
} from './permission-metadata.js';
import type { StaffRoleQuery } from './staff-roles.validation.js';
import { cashierRolePreset } from './cashier-role-preset.js';

type StaffRoleRow = typeof staffRoles.$inferSelect;

function toStaffRole(
  row: StaffRoleRow,
  permissions: string[],
): StaffRoleDefinition {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    catalogVersion: row.catalogVersion,
    permissions,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Owner role directory reads (GYM-82).
 *
 * Role administration is an Owner-only surface. The routes declare the
 * protected `staff` resource and no catalogue action, so the shared scope
 * helper resolves the caller's live membership and denies every Manager,
 * custom-role and Platform-Admin-only principal. No role grant can widen
 * that boundary: `staff` allows no permission key at all.
 *
 * Reads never expose another organization's role: the query is scoped to the
 * organization the live membership resolved, and the database's member SELECT
 * policies stay in place so custom staff can still resolve their own
 * permissions.
 */
@Injectable()
export class StaffRolesReadService {
  constructor(
    private readonly rbacRollout: RbacRolloutState,
    private readonly credentialGate: CredentialGateService,
  ) {}

  async listForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: StaffRoleQuery },
    budget?: IdentityReadBudget,
  ): Promise<StaffRoleListResponse> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, { resource: 'staff' }, false);
        const rows = await tx
          .select()
          .from(staffRoles)
          .where(eq(staffRoles.organizationId, scope.organizationId))
          // Stable order with an id tie-breaker: two roles created in the same
          // transaction-timestamp tick still page deterministically.
          .orderBy(asc(staffRoles.createdAt), asc(staffRoles.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        const hasMore = rows.length > query.limit;
        const page = rows.slice(0, query.limit);
        const stored = await this.loadPermissions(
          tx,
          page.map((row) => row.id),
        );
        return {
          items: page.map((row) =>
            toStaffRole(row, stored.get(row.id) ?? []),
          ),
          limit: query.limit,
          offset: query.offset,
          hasMore,
          catalog: this.permissionCatalog(),
        };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw new HttpException(error.getResponse(), error.getStatus());
      throw translateCustomerDatabaseError(error);
    }
  }

  async get(
    user: AuthenticatedUser,
    input: () => { organizationId: string; roleId: string },
    budget?: IdentityReadBudget,
  ): Promise<StaffRoleDetail> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, roleId } = input();
        return readCustomerScope(
          tx,
          user,
          {
            organizationHeader: organizationId,
            resource: 'staff',
          },
          async (tx, scope) => {
            const [row] = await tx
              .select()
              .from(staffRoles)
              .where(
                and(
                  eq(staffRoles.organizationId, scope.organizationId),
                  eq(staffRoles.id, roleId),
                ),
              );
            if (!row) throw new CustomerDomainError('NOT_FOUND');
            const stored = await this.loadPermissions(tx, [row.id]);
            return {
              ...toStaffRole(row, stored.get(row.id) ?? []),
              catalog: this.permissionCatalog(),
            };
          },
        );
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw new HttpException(error.getResponse(), error.getStatus());
      throw translateCustomerDatabaseError(error);
    }
  }

  /**
   * The permission catalogue as the role editor may see it.
   *
   * This is a static description of what a custom role may hold, not a
   * capability list of the caller: `implemented` says an implemented route
   * binds the action, `activated` says this deployment activates it for
   * custom roles. A key that is implemented but not activated is a distinct,
   * honest state: the role may store it, and it still grants nothing until
   * the action is activated.
   *
   * `requires` and `limitation` describe what the operation needs and what it
   * may not do, so the editor can tell the Owner that a grant is incomplete
   * before the role is stored rather than after a request is refused. They
   * never widen a grant and never make a definition invalid.
   */
  async permissionCatalogMetadata(
    user: AuthenticatedUser,
    input: () => string,
    budget?: IdentityReadBudget,
  ): Promise<StaffRolePermissionCatalog> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) =>
        readCustomerScope(
          tx,
          user,
          {
            organizationHeader: input(),
            resource: 'staff',
          },
          async () => this.permissionCatalog(),
        ),
        budget,
      );
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw new HttpException(error.getResponse(), error.getStatus());
      throw translateCustomerDatabaseError(error);
    }
  }

  private permissionCatalog(): StaffRolePermissionCatalog {
    const items: StaffRolePermission[] = permissionMetadataKeys.map((key) => {
      const definition = permissionCatalog[key];
      const presentation = permissionMetadataFor(key);
      const requirement = permissionRequirementFor(key);
      const implemented = isImplementedAction(key);
      return {
        key,
        label: presentation.label,
        group: permissionGroupLabel(presentation.group),
        boundary: definition.boundary,
        grantable: definition.grantable,
        implemented,
        // Only an implemented action can be activated: a rollout entry
        // for an action no route binds must not be presented as
        // available.
        activated: implemented && this.rbacRollout.isActionEnabled(key),
        requires: [...requirement.requires],
        limitation: requirement.limitation,
      };
    });
    return { catalogVersion: PERMISSION_CATALOG_VERSION, items, cashierPreset: cashierRolePreset };
  }

  private async loadPermissions(
    tx: DatabaseTransaction,
    roleIds: string[],
  ): Promise<Map<string, string[]>> {
    const stored = new Map<string, string[]>();
    if (roleIds.length === 0) return stored;
    const rows = await tx
      .select({
        staffRoleId: staffRolePermissions.staffRoleId,
        permissionKey: staffRolePermissions.permissionKey,
      })
      .from(staffRolePermissions)
      .where(inArray(staffRolePermissions.staffRoleId, roleIds));
    for (const row of rows) {
      const keys = stored.get(row.staffRoleId) ?? [];
      keys.push(row.permissionKey);
      stored.set(row.staffRoleId, keys);
    }
    for (const keys of stored.values()) keys.sort((a, b) => a.localeCompare(b));
    return stored;
  }
}
