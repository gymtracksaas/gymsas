import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PERMISSION_CATALOG_VERSION } from '../authorization/permission-catalog.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import type { StaffRoleDefinition } from './staff-roles.contracts.js';
import type { CreateStaffRole } from './staff-roles.validation.js';

/**
 * The role insert.
 *
 * The column list is written out instead of derived from the Drizzle model so
 * it stays aligned exactly with the runtime column grant: the runtime may
 * insert the organization, the name and the catalogue version, and the
 * database supplies the role id and the creation timestamp.
 *
 * The creation timestamp comes back as the ISO-8601 instant the contract
 * publishes. A raw statement is not mapped by the ORM, so the value arrives
 * straight from the driver in PostgreSQL's own text form
 * (`2026-10-21 15:31:58.435793+00`), which is neither an ISO timestamp nor a
 * JavaScript Date and carries the session's timezone offset. The database
 * formats it here instead, so the contract's timestamp never depends on how
 * the driver happens to decode a timestamptz.
 */
export function staffRoleInsert(
  organizationId: string,
  name: string,
  catalogVersion: number,
): SQL {
  return sql`
    INSERT INTO app.staff_roles (organization_id, name, catalog_version)
    VALUES (${organizationId}, ${name}, ${catalogVersion})
    RETURNING id, name, catalog_version,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
  `;
}

/**
 * The permission grants of one role.
 *
 * One statement, one parameter per value, and the same narrow column list as
 * the runtime grant. An empty key set inserts nothing at all: a default-deny
 * role stores no grant row.
 */
export function staffRolePermissionInsert(
  roleId: string,
  permissionKeys: readonly string[],
): SQL | null {
  if (permissionKeys.length === 0) return null;
  return sql`
    INSERT INTO app.staff_role_permissions (staff_role_id, permission_key)
    VALUES ${sql.join(
      permissionKeys.map((key) => sql`(${roleId}, ${key})`),
      sql`, `,
    )}
  `;
}

/**
 * Owner role creation (GYM-82).
 *
 * The role row, every permission row and exactly one audit event are written
 * in ONE restricted-runtime transaction that also holds the organization
 * mutex. A failure anywhere rolls the whole thing back: a role without its
 * grants, a grant without its role, or a role without its audit trail are all
 * impossible states.
 *
 * The transaction is the ordinary `gymtrack_runtime` connection with the
 * verified identity bound. There is no admin credential, no privileged
 * transaction setting and no second authorization path: the caller is
 * authorized by the live Owner membership the shared scope helper resolved.
 *
 * The organization, the role id, the catalog version and the timestamps are
 * the server's to pick. A caller-supplied organization id, role id, catalog
 * version or timestamp is rejected by the request contract before it reaches
 * this service.
 */
@Injectable()
export class StaffRolesWriteService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AdminAuditService,
  ) {}

  async create(
    user: AuthenticatedUser,
    organizationId: string,
    input: CreateStaffRole,
  ): Promise<StaffRoleDefinition> {
    try {
      return await withCustomerWrite(
        this.database,
        user,
        { organizationHeader: organizationId, resource: 'staff' },
        async (tx, scope) => {
          const [inserted] = await tx.execute(
            staffRoleInsert(
              scope.organizationId,
              input.name,
              PERMISSION_CATALOG_VERSION,
            ),
          );
          const roleId = inserted?.['id'];
          const storedName = inserted?.['name'];
          const storedVersion = inserted?.['catalog_version'];
          const createdAt = inserted?.['created_at'];
          if (
            typeof roleId !== 'string' ||
            typeof storedName !== 'string' ||
            typeof storedVersion !== 'number' ||
            typeof createdAt !== 'string' ||
            !Number.isFinite(Date.parse(createdAt))
          ) {
            throw new CustomerDomainError('INTERNAL_ERROR');
          }

          const grants = staffRolePermissionInsert(roleId, input.permissions);
          if (grants !== null) await tx.execute(grants);

          await this.audit.record(tx, {
            actorAuthUserId: user.id,
            eventType: 'staff_role.created',
            organizationId: scope.organizationId,
            resourceType: 'staff_role',
            resourceId: roleId,
            metadata: {
              name: storedName,
              catalogVersion: storedVersion,
              permissions: input.permissions,
            },
          });

          return {
            id: roleId,
            organizationId: scope.organizationId,
            name: storedName,
            catalogVersion: storedVersion,
            permissions: input.permissions,
            createdAt,
          };
        },
      );
    } catch (error) {
      // A concurrent create of the same normalized name in the same
      // organization is a business conflict (the per-organization unique index
      // is authoritative), never a 500 and never a partial role.
      throw translateCustomerDatabaseError(error);
    }
  }
}
