import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PERMISSION_CATALOG_VERSION } from '../authorization/permission-catalog.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { deferredInput, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { bindStaffAdminScope } from '../staff/staff-scope.js';
import type { StaffRoleDefinition } from './staff-roles.contracts.js';
import type { StaffRoleEditPreview } from './staff-roles.contracts.js';
import { staffRolePermissions, staffRoles } from '../database/schema/staff-roles.schema.js';
import {
  confirmStaffRoleEdit,
  createStaffRole,
  editStaffRolePermissions,
  staffRolePermissionKeys,
  type CreateStaffRole,
} from './staff-roles.validation.js';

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

export function staffRolePermissionArray(permissionKeys: readonly string[]): SQL {
  return sql`ARRAY[${sql.join(
    permissionKeys.map((key) => sql`${key}`),
    sql`, `,
  )}]::text[]`;
}

function canonicalStaffImpact(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const rows = value.map((entry) => {
    if (!entry || typeof entry !== 'object') return null;
    const row = entry as Record<string, unknown>;
    if (typeof row['membershipId'] !== 'string' || typeof row['authUserId'] !== 'string' ||
        !Array.isArray(row['siteIds']) || !row['siteIds'].every((siteId) => typeof siteId === 'string')) return null;
    return { membershipId: row['membershipId'], authUserId: row['authUserId'], siteIds: [...row['siteIds'] as string[]].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) };
  });
  if (rows.some((row) => row === null)) return null;
  return JSON.stringify(rows);
}

export async function insertStaffRole(
  tx: DatabaseTransaction,
  audit: AdminAuditService,
  actorAuthUserId: string,
  organizationId: string,
  input: CreateStaffRole,
): Promise<StaffRoleDefinition> {
  const [inserted] = await tx.execute(
    staffRoleInsert(
      organizationId,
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

  await audit.record(tx, {
    actorAuthUserId: actorAuthUserId,
    eventType: 'staff_role.created',
    organizationId: organizationId,
    resourceType: 'staff_role',
    resourceId: roleId,
    metadata: {
      name: storedName,
      catalogVersion: storedVersion,
      permissions: input.permissions,
    },
    history: { category: 'role' },
  });

  return {
    id: roleId,
    organizationId: organizationId,
    name: storedName,
    catalogVersion: storedVersion,
    permissions: input.permissions,
    createdAt,
  };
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
    organizationHeader: unknown,
    body: unknown,
  ): Promise<StaffRoleDefinition> {
    const deferred = deferredInput(() => createStaffRole(body));
    try {
      return await withCustomerWrite(
        this.database,
        user,
        { organizationHeader, resource: 'staff' },
        async (tx, scope) => {
          return insertStaffRole(tx, this.audit, user.id, scope.organizationId, deferred.value());
        },
        deferred.validate,
      );
    } catch (error) {
      // A concurrent create of the same normalized name in the same
      // organization is a business conflict (the per-organization unique index
      // is authoritative), never a 500 and never a partial role.
      throw translateCustomerDatabaseError(error);
    }
  }

  async previewEdit(user: AuthenticatedUser, organizationHeader: unknown, rawRoleId: unknown, body: unknown): Promise<StaffRoleEditPreview> {
    const deferred = deferredInput(() => ({
      roleId: uuid(rawRoleId),
      permissions: editStaffRolePermissions(body),
    }));
    try {
      return await withCustomerWrite(this.database, user, { organizationHeader, resource: 'staff' }, async (tx, scope) => {
      const { roleId, permissions } = deferred.value();
      // The impact query reads every membership governed by the role. The
      // staff directory policy only exposes rows for the transaction-scoped
      // organization the API has already verified, so bind it before reading.
      await bindStaffAdminScope(tx, scope);
      const [role] = await tx.select({ revision: staffRoles.editRevision }).from(staffRoles).where(and(eq(staffRoles.id, roleId), eq(staffRoles.organizationId, scope.organizationId)));
      if (!role) throw new CustomerDomainError('NOT_FOUND');
      const existingRows = await tx.select({ key: staffRolePermissions.permissionKey }).from(staffRolePermissions).where(eq(staffRolePermissions.staffRoleId, roleId));
      const existing = existingRows.map((row) => row.key).sort();
      const existingSet = new Set<string>(existing);
      const proposed = new Set<string>(permissions);
      const affected = await tx.execute(sql`SELECT m.id AS "membershipId", m.auth_user_id AS "authUserId",
        to_jsonb(COALESCE(array_agg(a.site_id ORDER BY a.site_id) FILTER (WHERE a.site_id IS NOT NULL), ARRAY[]::uuid[])) AS "siteIds"
        FROM app.staff_memberships m LEFT JOIN app.site_assignments a
          ON a.organization_id = m.organization_id AND a.staff_membership_id = m.id AND a.revoked_at IS NULL
        WHERE m.organization_id = ${scope.organizationId} AND m.custom_role_id = ${roleId} AND m.revoked_at IS NULL
        GROUP BY m.id, m.auth_user_id ORDER BY m.id`);
      const intent = randomUUID();
      const snapshot = affected.map((row) => ({ membershipId: row['membershipId'], authUserId: row['authUserId'], siteIds: row['siteIds'] }));
      const proposedPermissions = staffRolePermissionArray(permissions);
      const [saved] = await tx.execute(sql`INSERT INTO private.staff_role_edit_intents
        (id, organization_id, role_id, actor_auth_user_id, source_revision, proposed_permissions, impact_snapshot)
        VALUES (${intent}, ${scope.organizationId}, ${roleId}, ${user.id}, ${role.revision}, ${proposedPermissions}, ${JSON.stringify(snapshot)}::jsonb)
        RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at`);
      if (typeof saved?.['expires_at'] !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
      return { roleId, organizationId: scope.organizationId, sourceRevision: role.revision, proposedPermissions: permissions,
        added: permissions.filter((key) => !existingSet.has(key)), removed: existing.filter((key) => !proposed.has(key)),
        affectedCount: snapshot.length,
        // The private impact snapshot also binds the auth identity. The Owner
        // only needs the gym-scoped membership identity and site scope to
        // review impact; do not expose auth subject identifiers in the UI.
        affectedStaff: snapshot.map((row) => ({ membershipId: row['membershipId'] as string, siteIds: row['siteIds'] as string[] })),
        intent,
        expiresAt: saved['expires_at'] };
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async confirmEdit(user: AuthenticatedUser, organizationHeader: unknown, rawRoleId: unknown, body: unknown): Promise<StaffRoleDefinition> {
    const deferred = deferredInput(() => ({
      roleId: uuid(rawRoleId),
      intent: confirmStaffRoleEdit(body),
    }));
    try {
      return await withCustomerWrite(this.database, user, { organizationHeader, resource: 'staff' }, async (tx, scope) => {
      const { roleId, intent } = deferred.value();
      // Re-read the impact under the same verified staff scope used by preview;
      // otherwise RLS hides every row and the snapshot check would pass vacuously.
      await bindStaffAdminScope(tx, scope);
      const [preview] = await tx.execute(sql`SELECT id, role_id, source_revision, to_jsonb(proposed_permissions) AS proposed_permissions, impact_snapshot
        FROM private.staff_role_edit_intents WHERE id = ${intent} AND organization_id = ${scope.organizationId}
          AND actor_auth_user_id = ${user.id} AND role_id = ${roleId} AND consumed_at IS NULL AND expires_at > clock_timestamp()
        FOR UPDATE`);
      if (!preview) throw new CustomerDomainError('BUSINESS_CONFLICT');
      const [role] = await tx.select().from(staffRoles).where(and(eq(staffRoles.id, roleId), eq(staffRoles.organizationId, scope.organizationId)));
      if (!role || role.editRevision !== preview['source_revision']) throw new CustomerDomainError('BUSINESS_CONFLICT');
      const rows = await tx.execute(sql`SELECT m.id AS "membershipId", m.auth_user_id AS "authUserId",
        to_jsonb(COALESCE(array_agg(a.site_id ORDER BY a.site_id) FILTER (WHERE a.site_id IS NOT NULL), ARRAY[]::uuid[])) AS "siteIds"
        FROM app.staff_memberships m LEFT JOIN app.site_assignments a
          ON a.organization_id = m.organization_id AND a.staff_membership_id = m.id AND a.revoked_at IS NULL
        WHERE m.organization_id = ${scope.organizationId} AND m.custom_role_id = ${roleId} AND m.revoked_at IS NULL
        GROUP BY m.id, m.auth_user_id ORDER BY m.id`);
      const snapshot = rows.map((row) => ({ membershipId: row['membershipId'], authUserId: row['authUserId'], siteIds: row['siteIds'] }));
      if (canonicalStaffImpact(snapshot) !== canonicalStaffImpact(preview['impact_snapshot'])) throw new CustomerDomainError('BUSINESS_CONFLICT');
      let proposed: string[];
      try {
        proposed = staffRolePermissionKeys(preview['proposed_permissions']);
      } catch {
        throw new CustomerDomainError('BUSINESS_CONFLICT');
      }
      const replaced = await tx.delete(staffRolePermissions).where(eq(staffRolePermissions.staffRoleId, roleId))
        .returning({ key: staffRolePermissions.permissionKey });
      const previousPermissions = replaced.map(({ key }) => key).sort();
      const grants = staffRolePermissionInsert(roleId, proposed);
      if (grants) await tx.execute(grants);
      const [updated] = await tx.update(staffRoles).set({ editRevision: role.editRevision + 1 }).where(and(eq(staffRoles.id, roleId), eq(staffRoles.editRevision, role.editRevision))).returning();
      if (!updated) throw new CustomerDomainError('BUSINESS_CONFLICT');
      await tx.execute(sql`UPDATE private.staff_role_edit_intents SET consumed_at = clock_timestamp() WHERE id = ${intent}`);
      const kept = new Set<string>(previousPermissions);
      if (kept.size !== proposed.length || proposed.some((key) => !kept.has(key))) {
        await this.audit.record(tx, { actorAuthUserId: user.id, eventType: 'staff_role.permissions_updated', organizationId: scope.organizationId,
          resourceType: 'staff_role', resourceId: roleId,
          metadata: { name: updated.name, revision: updated.editRevision, permissions: proposed, previousPermissions },
          history: { category: 'role' } });
      }
      return { id: updated.id, organizationId: updated.organizationId, name: updated.name, catalogVersion: updated.catalogVersion,
        permissions: proposed, createdAt: updated.createdAt.toISOString() };
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
